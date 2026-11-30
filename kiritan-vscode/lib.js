// Plain logic for the Kiritan extension. No VS Code imports, so it can be tested with plain Node.
"use strict";

const crypto = require("node:crypto");
const http = require("node:http");
const path = require("node:path");

// Files that may contain secrets. These are NEVER shared, whatever the settings say.
const SENSITIVE_FILE = /(^|[\\/])(\.env(\.[\w.-]+)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|[^\\/]*\.(pem|key|p12|pfx|kdbx|keystore|jks)|credentials(\.json)?|secrets?(\.[\w-]+)?\.(json|ya?ml|txt|env)|[^\\/]*password[^\\/]*)$/i;
const SENSITIVE_FOLDER = /(^|[\\/])\.(ssh|aws|gnupg|azure|kube)[\\/]/i;

/** Can this document be shared with Kiritan? Returns { ok, tooBig, reason }. */
function shareableDocument({ scheme, fsPath, length, maxBytes }) {
  if (scheme !== "file") return { ok: false, reason: "not a file on disk" };
  if (SENSITIVE_FILE.test(fsPath) || SENSITIVE_FOLDER.test(fsPath)) return { ok: false, reason: "might contain secrets" };
  return { ok: true, tooBig: length > maxBytes };
}

// vscode.DiagnosticSeverity: 0 = Error, 1 = Warning, 2 = Information, 3 = Hint
const SEVERITY = ["error", "warning"];

/** Keeps errors and warnings only, sorted by line, 1-based line numbers, at most 30. */
function summarizeDiagnostics(list) {
  return list
    .filter((d) => d.severity === 0 || d.severity === 1)
    .sort((a, b) => a.line - b.line)
    .slice(0, 30)
    .map((d) => ({
      line: d.line + 1,
      severity: SEVERITY[d.severity],
      message: String(d.message).slice(0, 300),
      source: d.source ? String(d.source) : "",
      code: d.code == null ? "" : String(d.code),
    }));
}

/** A fingerprint of what matters, so the same context is never sent twice. Covers the state too (M2 Step 2). */
function hashContext(ctx) {
  const key = JSON.stringify([
    ctx.state ?? "live", ctx.reason ?? null, ctx.file ?? null, ctx.exists ?? null, ctx.content ?? null, ctx.dirty ?? null,
    ctx.cursor?.line ?? null, ctx.selection?.text ?? null, ctx.diagnostics ?? null, ctx.workspaceFolders ?? null,
  ]);
  return crypto.createHash("sha1").update(key).digest("hex");
}

// Only commands that run code are shared, never commands that might show secrets (git, ssh, curl...).
const SHAREABLE_COMMANDS = new Set(["node", "npm", "npx", "pnpm", "yarn", "python", "python3", "py", "php", "composer", "deno", "bun", "pytest", "vitest", "jest", "tsc"]);
const SECRET_IN_COMMAND = /(token|password|passwd|secret|api[_-]?key|auth)\s*[=:]|--password|\b(set|export)\s+\w*(key|token|secret|password)/i;

function isShareableCommand(commandLine) {
  const trimmed = String(commandLine ?? "").trim();
  if (!trimmed || SECRET_IN_COMMAND.test(trimmed)) return false;
  const rest = trimmed.replace(/^&\s*/, ""); // PowerShell's call operator: & "C:\...\node.exe" a.js
  const quoted = rest.match(/^["']([^"']+)["']/);
  const first = quoted ? quoted[1] : rest.split(/\s+/)[0];
  const name = path.basename(first.replace(/\\/g, "/")).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
  return SHAREABLE_COMMANDS.has(name);
}

// Terminal colors and VS Code's hidden shell-integration markers.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** Removes colors and markers, handles \r (progress bars), and keeps the END (where errors are). */
function cleanTerminalOutput(raw, max = 6000) {
  let text = String(raw ?? "").replace(ANSI, "");
  text = text
    .split("\n")
    .map((line) => line.split("\r").filter((part) => part !== "").pop() ?? "")
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > max ? text.slice(-max) : text;
}

// vscode.SymbolKind: 5 Method, 8 Constructor, 11 Function, 12 Variable, 13 Constant
const FUNCTION_KINDS = new Set([5, 8, 11]);
const VARIABLE_KINDS = new Set([12, 13]); // like: const greet = (name) => { ... }

/** Turns VS Code's symbols (two possible shapes) into one simple shape. */
function normalizeSymbols(raw) {
  return (raw ?? []).filter(Boolean).map((s) => {
    const range = s.range ?? s.location?.range;
    return {
      name: s.name,
      kind: s.kind,
      range: { start: { line: range.start.line, character: range.start.character }, end: { line: range.end.line, character: range.end.character } },
      children: normalizeSymbols(s.children),
    };
  });
}

function contains(range, pos) {
  if (pos.line < range.start.line || pos.line > range.end.line) return false;
  if (pos.line === range.start.line && pos.character < range.start.character) return false;
  if (pos.line === range.end.line && pos.character > range.end.character) return false;
  return true;
}

/** The innermost function around the cursor (0-based positions), or null. */
function findEnclosingFunction(symbols, pos) {
  let best = null;
  const visit = (list) => {
    for (const s of list) {
      if (!contains(s.range, pos)) continue;
      const multiLine = s.range.end.line > s.range.start.line;
      if (FUNCTION_KINDS.has(s.kind) || (VARIABLE_KINDS.has(s.kind) && multiLine)) best = s;
      visit(s.children);
    }
  };
  visit(symbols);
  return best;
}

// ---------- Phase 4.5: Code with me ----------

/** What "Write this for me" should write: the selection, or a comment on (or just above) the cursor line. */
function instructionAt(text, line, selectionText = "") {
  if (selectionText && selectionText.trim()) return selectionText.trim().slice(0, 1000);
  const lines = String(text ?? "").split(/\r?\n/);
  for (const index of [line - 1, line - 2]) {
    const raw = (lines[index] ?? "").trim();
    const comment = raw.match(/^(?:\/\/|#|\/\*+|\*)\s*(.+?)\s*(?:\*\/)?$/);
    if (comment && comment[1].length > 3) return comment[1];
  }
  return "";
}

/**
 * Where to find Kiritan's bridge file. Normally ~/.code-hero/bridge.json. A dedicated TEST VS Code instance is started
 * with KIRITAN_BRIDGE_FILE pointing at the test app's own file, so the learner's normal VS Code (which doesn't have
 * that variable) never finds or joins a test app. Only an absolute path counts.
 */
function bridgeFilePath(env, homedir) {
  const override = typeof env?.KIRITAN_BRIDGE_FILE === "string" ? env.KIRITAN_BRIDGE_FILE.trim() : "";
  return override && path.isAbsolute(override) ? override : path.join(homedir, ".code-hero", "bridge.json");
}

/** Only apply a proposal to files inside the open workspace, and never to secret files. */
function canApplyTo(fsPath, workspaceFolders) {
  if (!shareableDocument({ scheme: "file", fsPath, length: 0, maxBytes: 1 }).ok) return false;
  const norm = (p) => String(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const file = norm(fsPath);
  return workspaceFolders.some((folder) => file.startsWith(`${norm(folder)}/`));
}

// ---------- M2 Step 2: protocol 2 ----------

const PROTOCOL = 2;
const sha256 = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

/** A random 128-bit session id: one per extension host (one VS Code window run). Reloading the window makes a new one. */
function newSessionId() {
  return crypto.randomBytes(16).toString("hex");
}

/**
 * The state channel. Every state message (context, focus, terminal) gets the next seq number and is sent only after
 * the previous one has finished, so Kiritan receives them in exactly the order they were made. Kiritan ignores a
 * message whose seq isn't newer than the last one from this window, so two messages sent at once could otherwise
 * arrive swapped, and the older one (a focus change, say) would be lost.
 * send(route, body) → Promise<{ ok, status, body }>. Returns { session, post(route, body), lastSeq() }.
 */
function createStateChannel({ session = newSessionId(), send, now = Date.now }) {
  let seq = 0;
  let tail = Promise.resolve();
  const post = (route, body) => {
    // The envelope goes last, so a body can never change the session or the number.
    const job = tail.then(() => send(route, { ...body, protocol: PROTOCOL, session, seq: ++seq, sentAt: now() }));
    tail = job.catch(() => undefined);
    return job;
  };
  return { session, post, lastSeq: () => seq };
}

/**
 * The active editor as Kiritan sees it (the body of POST /context, before the envelope).
 *   doc: { scheme, fsPath, uri, text, languageId, isDirty, exists } or null (no editor).
 *   - sharing paused → "unshared" (reason "paused"): no path, nothing else.
 *   - no editor → "none".
 *   - a secret file, or an untitled or non-file document → "unshared": NO path and NO content.
 *   - a file that's gone from disk (or can't be reached) → "live" with exists:false and no content.
 *   - otherwise "live": path, file:// URI, content (null if too big), its SHA-256 and size, and the editor details.
 */
function describeEditor({ doc = null, paused = false, maxBytes, cursor = null, selection = null, diagnostics = [], workspaceFolders = [], appName = "" }) {
  if (paused) return { state: "unshared", reason: "paused" };
  if (!doc) return { state: "none", workspaceFolders };
  const length = typeof doc.text === "string" ? doc.text.length : 0;
  const check = shareableDocument({ scheme: doc.scheme, fsPath: doc.fsPath, length, maxBytes });
  if (!check.ok) return { state: "unshared", reason: doc.scheme === "file" ? "sensitive" : "not-a-file", workspaceFolders };
  const base = { state: "live", file: doc.fsPath, uri: doc.uri, workspaceFolders, editor: appName, language: doc.languageId, dirty: Boolean(doc.isDirty) };
  if (!doc.exists) return { ...base, exists: false };
  const content = check.tooBig ? null : doc.text;
  return {
    ...base,
    exists: true,
    content,
    contentHash: content === null ? null : sha256(content),
    bytes: Buffer.byteLength(doc.text, "utf8"),
    cursor,
    selection,
    diagnostics,
  };
}

/**
 * The focus to report when (re)connecting: the window's real focus. A dedicated TEST instance (KIRITAN_BRIDGE_FILE is
 * set) can be told to count as focused (KIRITAN_TEST_FOCUS=assume-focused), because a window started by a background
 * process often never gets the operating system's focus. Your normal VS Code has neither variable, so only its real
 * focus counts. Later focus changes are always the real ones.
 */
function initialFocus(env, focused) {
  if (focused) return true;
  const testInstance = typeof env?.KIRITAN_BRIDGE_FILE === "string" && path.isAbsolute(env.KIRITAN_BRIDGE_FILE.trim());
  return testInstance && env.KIRITAN_TEST_FOCUS === "assume-focused";
}

/**
 * One request to Kiritan's bridge (127.0.0.1 only). Every request names this window's session in the
 * X-Kiritan-Session header: that is its sign of life. info: { port, token } from the bridge file, or null.
 * Resolves to { ok, status, body } (status 0 = Kiritan isn't reachable); it never throws.
 */
function bridgeRequest(info, method, route, body, { session, userAgent = "kiritan-vscode", timeoutMs = 3000 } = {}) {
  if (!info) return Promise.resolve({ ok: false, status: 0, body: null });
  return new Promise((resolve) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: "127.0.0.1",
      port: info.port,
      path: route,
      method,
      timeout: timeoutMs,
      headers: {
        Authorization: `Bearer ${info.token}`,
        "User-Agent": userAgent,
        ...(session ? { "X-Kiritan-Session": session } : {}),
        ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}),
      },
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ ok: res.statusCode === 200, status: res.statusCode, body: parsed });
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve({ ok: false, status: 0, body: null }));
    if (data) req.write(data);
    req.end();
  });
}

module.exports = {
  PROTOCOL,
  newSessionId,
  createStateChannel,
  describeEditor,
  initialFocus,
  bridgeRequest,
  shareableDocument,
  summarizeDiagnostics,
  hashContext,
  isShareableCommand,
  cleanTerminalOutput,
  normalizeSymbols,
  findEnclosingFunction,
  instructionAt,
  canApplyTo,
  bridgeFilePath,
};
