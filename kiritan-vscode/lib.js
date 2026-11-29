// Plain logic for the Kiritan extension. No VS Code imports, so it can be tested with plain Node.
"use strict";

const crypto = require("node:crypto");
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

/** A fingerprint of what matters, so the same context is never sent twice. */
function hashContext(ctx) {
  const key = JSON.stringify([ctx.file, ctx.content, ctx.dirty, ctx.cursor?.line ?? null, ctx.selection?.text ?? null, ctx.diagnostics]);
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

module.exports = {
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
