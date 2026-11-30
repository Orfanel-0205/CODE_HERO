// WorkContext (M2 Step 1): the ONE place that knows what you're working on. In memory only, never written to disk.
//   - VS Code windows ("sessions", protocol 2): each with its own message counter (seq), its workspace folders, its
//     editor state, and its terminal runs.
//   - The active window: the connected window that most recently GAINED focus. Losing focus never clears it (clicking
//     into Kiritan takes focus from VS Code). When it disconnects there is no active window until one gains focus again.
//   - The editor state of a window: live, unshared, none, deleted, or (for a window that went silent) disconnected.
//   - Terminal runs, tagged with the window and workspace they came from (kept 10 minutes, 3 per window).
//   - The last file you saved THIS session in lessons/ or projects/ (D1). Never a guess from file dates.
//   - The old 0.4.0 extension (no protocol field): one legacy session, used only until a protocol-2 window connects (C1).
// Every message is checked BEFORE anything changes: an invalid or stale message changes nothing.
// Rules: docs/m2-plan.md ("Sessions and windows", "Freshness rules").

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PROTOCOL = 2;
export const MAX_SESSIONS = 8;
export const MAX_TOMBSTONES = 64;
export const TERMINAL_RETENTION_MS = 10 * 60 * 1000;
export const MAX_TERMINAL_RUNS_PER_SESSION = 3;
export const FOCUS_PAST_MS = 60 * 1000;
export const FOCUS_FUTURE_MS = 5 * 1000;
export const MAX_PATH_LENGTH = 1024;
export const MAX_CHECK_CACHE = 20;
export const LEGACY = "legacy";
const TOO_BIG = "too big to share (name only)";
const SESSION_ID = /^[0-9a-f]{32}$/;
const APPROVED_SAVE_DIRS = new Set(["lessons", "projects"]);
const EDITOR_STATES = new Set(["live", "unshared", "none"]);
const UNSHARED_REASONS = new Set(["sensitive", "not-a-file", "paused"]); // paused: you paused sharing (M2 Step 2)
const MAX_URI_LENGTH = 4096;

// The extension's secret-file rule (kiritan-vscode/lib.js), checked again here: a message is never trusted just because
// it came through the bridge. tests/workcontext.test.js checks that the two copies are identical.
export const SENSITIVE_FILE = /(^|[\\/])(\.env(\.[\w.-]+)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|[^\\/]*\.(pem|key|p12|pfx|kdbx|keystore|jks)|credentials(\.json)?|secrets?(\.[\w-]+)?\.(json|ya?ml|txt|env)|[^\\/]*password[^\\/]*)$/i;
export const SENSITIVE_FOLDER = /(^|[\\/])\.(ssh|aws|gnupg|azure|kube)[\\/]/i;

/** A message that breaks the rules: the bridge answers 400 and nothing changes. */
export class ContextMessageError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}
const fail = (message) => { throw new ContextMessageError(message); };

const key = (p) => path.resolve(p).toLowerCase(); // Windows paths ignore case
const insideOrSame = (dir, target) => {
  const rel = path.relative(key(dir), key(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

export function isSensitivePath(file) {
  return SENSITIVE_FILE.test(file) || SENSITIVE_FOLDER.test(file);
}

export function validateSessionId(id) {
  if (typeof id !== "string" || !SESSION_ID.test(id)) fail("The session id must be 32 lowercase hex characters.");
  return id;
}

export function validateSeq(seq) {
  if (!Number.isSafeInteger(seq) || seq < 1) fail("seq must be a whole number of at least 1 (and a safe integer).");
  return seq;
}

/** An editor file: absolute, a sane length, and never a file that might contain secrets. Returns the resolved path. */
export function validateFilePath(file) {
  if (typeof file !== "string" || !file) fail("The editor context needs a file.");
  if (file.length > MAX_PATH_LENGTH) fail("That file path is too long.");
  if (file.includes("\0")) fail("That file path isn't valid.");
  if (!path.isAbsolute(file)) fail("The file path must be absolute.");
  const resolved = path.resolve(file);
  if (isSensitivePath(resolved)) fail("That file might contain secrets, so it is never shared.");
  return resolved;
}

/**
 * The envelope of a message. Returns null for the old extension (no protocol, session or seq at all), or
 * { session, seq } for protocol 2. Anything in between is malformed.
 */
export function readEnvelope(raw, { headerSession = null } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("The message must be a JSON object.");
  if (raw.protocol === undefined && raw.session === undefined && raw.seq === undefined && headerSession == null) return null;
  if (raw.protocol !== PROTOCOL) fail("Unknown protocol: only protocol 2 is understood (or none at all, for the old extension).");
  const session = validateSessionId(raw.session);
  if (headerSession != null && headerSession !== session) fail("The session header and the message's session don't match.");
  const seq = validateSeq(raw.seq);
  if (raw.sentAt !== undefined && !(typeof raw.sentAt === "number" && Number.isFinite(raw.sentAt) && raw.sentAt >= 0)) {
    fail("sentAt must be a time in milliseconds.");
  }
  return { session, seq };
}

export function normalizeSelection(selection) {
  if (!selection || typeof selection.text !== "string" || !selection.text.trim()) return null;
  const whole = (value) => (Number.isInteger(value) && value > 0 ? value : null);
  return { startLine: whole(selection.startLine), endLine: whole(selection.endLine), text: selection.text.slice(0, 8000) };
}

// The optional editor fields: wrong types are cleaned up (as since Phase 2), never trusted.
function cleanEditorFields(raw, maxFileKB) {
  const text = (value, max) => (typeof value === "string" ? value.slice(0, max) : "");
  const whole = (value) => (Number.isInteger(value) && value >= 0 ? value : null);
  const diagnostics = Array.isArray(raw.diagnostics)
    ? raw.diagnostics.slice(0, 50).map((d) => ({
      line: whole(d?.line),
      severity: d?.severity === "error" ? "error" : "warning",
      message: text(d?.message, 400),
      source: text(d?.source, 40),
      code: text(d?.code == null ? "" : String(d.code), 40),
    })).filter((d) => d.line && d.message)
    : [];
  return {
    language: text(raw.language, 40),
    dirty: Boolean(raw.dirty),
    content: typeof raw.content === "string" && raw.content.length <= maxFileKB * 1024 ? raw.content : null,
    cursor: raw.cursor ? { line: whole(raw.cursor.line), character: whole(raw.cursor.character) } : null,
    selection: normalizeSelection(raw.selection),
    diagnostics,
    editorName: text(raw.editor, 60),
  };
}

// Workspace folders: absolute paths only (anything else is dropped), at most 10.
function cleanWorkspaceFolders(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((f) => typeof f === "string" && f.length <= MAX_PATH_LENGTH && !f.includes("\0") && path.isAbsolute(f))
    .slice(0, 10).map((f) => path.resolve(f));
}

/**
 * M2 Step 2 (protocol 2): a workspace folder is a CLAIM by the window, and it widens what's trusted (terminal runs
 * inside it can go with a question; Code with me may write there through VS Code). So a claim that covers too much is
 * dropped: a drive root (C:\) or network-share root, your whole home folder, or a secret folder (.ssh, .aws...).
 */
export function isTooBroadWorkspace(folder, { home = os.homedir() } = {}) {
  const resolved = path.resolve(folder);
  const { root } = path.parse(resolved);
  if (key(resolved) === key(root)) return true;
  if (key(resolved) === key(home)) return true;
  return SENSITIVE_FOLDER.test(`${resolved}${path.sep}`);
}

/** Protocol 2: the URI must be the file:// URI of exactly this path (any other scheme or path is refused). */
export function validateFileUri(uri, file) {
  if (typeof uri !== "string" || !uri || uri.length > MAX_URI_LENGTH) fail("A shared file needs its file:// URI.");
  let fromUri;
  try {
    if (new URL(uri).protocol !== "file:") fail("Only file:// documents are shared as files.");
    fromUri = path.resolve(fileURLToPath(uri));
  } catch (err) {
    if (err instanceof ContextMessageError) throw err;
    fail("That URI isn't a valid file:// URI.");
  }
  if (key(fromUri) !== key(file)) fail("The URI and the file path name different files.");
  return uri;
}

export const sha256 = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");
const lineCount = (text) => text.split(/\r\n|\r|\n/).length;

/**
 * Protocol 2: the content, its hash and size, the selection, the cursor and the problems must all describe the SAME
 * document (provenance). A mismatch means a broken or forged message: 400, nothing changes. Returns the problems that
 * fit inside the content (a language server can lag behind the text by a moment, so those are dropped, not refused).
 */
function checkProvenance(raw, fields) {
  if (!Number.isSafeInteger(raw.bytes) || raw.bytes < 0) fail("A shared file needs its size in bytes.");
  if (raw.content === null || raw.content === undefined) return fields.diagnostics; // too big to send: name only
  if (typeof raw.content !== "string") fail("content must be text or null.");
  if (typeof raw.contentHash !== "string" || !/^[0-9a-f]{64}$/.test(raw.contentHash)) fail("Shared content needs its SHA-256 (contentHash).");
  if (sha256(raw.content) !== raw.contentHash) fail("The content doesn't match its contentHash.");
  if (Buffer.byteLength(raw.content, "utf8") !== raw.bytes) fail("The content doesn't match its size in bytes.");
  const lines = lineCount(raw.content);
  const sel = fields.selection;
  if (sel) {
    if (!raw.content.includes(sel.text)) fail("The selection isn't part of the shared content.");
    if ((sel.startLine && sel.startLine > lines) || (sel.endLine && sel.endLine > lines)) fail("The selection is outside the shared content.");
  }
  if (fields.cursor?.line && fields.cursor.line > lines) fail("The cursor is outside the shared content.");
  return fields.diagnostics.filter((d) => d.line <= lines);
}

// ---------- M2 Step 3: context assembly (what each task may attach, and how much) ----------

/**
 * Characters per token, measured 2026-11-30 on gemma3:4b through Ollama 0.40.19 (differences of prompt_eval_count):
 * numbered code 2.54, terminal output 2.57, plain code 2.82, English prose 4.68. The LOWEST is used, so an estimate
 * never undercounts (the plan's earlier "characters ÷ 3.5" undercounted code by about 38%).
 * Measured too: Ollama REFUSES a prompt longer than num_ctx (no answer at all), and a prompt that leaves less room
 * than the answer needs gets its answer cut off (done_reason "length"). So every request keeps
 * prompt ≤ (num_ctx − answer tokens) × BUDGET_SAFETY.
 */
export const CHARS_PER_TOKEN = 2.5;
export const BUDGET_SAFETY = 0.9;
export const estimateTokens = (text) => Math.ceil(String(text ?? "").length / CHARS_PER_TOKEN);
const charsFor = (tokens) => Math.max(0, Math.floor(tokens * CHARS_PER_TOKEN));

/**
 * The most each source may take (characters), and its share of the room left after the fixed prompt. Whichever is
 * smaller wins; the file gets what's left. Problems are also limited by count, and a file by lines.
 */
export const SOURCE_CAPS = Object.freeze({
  selection: { chars: 4000, share: 0.3 },
  problems: { chars: 1500, share: 0.1, count: 10 },
  terminal: { chars: 1500, share: 0.2 },
  evidence: { chars: 1500, share: 0.15 },
  lesson: { chars: 2000, share: 0.2 },
  file: { lines: 300, lineChars: 400 },
});

/**
 * What each task may attach (docs/m2-plan.md, "What each task attaches"). A source that isn't listed is never
 * attached, whatever a runner asks for. files: where the file may come from, in order:
 *   editor (the active window's live file) · saved (D1: the file saved this session) · requested (a file the task
 *   names; its content still comes from the validated editor or from disk inside CODE_HERO) · error (the file a
 *   terminal error points to, inside that run's workspace).
 * check: fresh (always run again) · cached (typed questions only, C3) · none.
 */
export const RECIPES = Object.freeze({
  general: { sources: [], files: [] }, // 🌐 nothing at all (M1's checks still run in askAI)
  question: { sources: ["file", "selection", "problems", "terminal", "check"], files: ["editor", "saved"], check: "cached" },
  explain: { sources: ["selection"], files: ["requested"] }, // the selected code; the file only proves where it's from
  // A review is about the check's evidence, so the evidence may take more room (and the lesson text a little less).
  review: { sources: ["file", "problems", "lesson", "check"], files: ["requested"], check: "fresh", caps: { evidence: { chars: 2500, share: 0.3 }, lesson: { chars: 2000, share: 0.15 } } },
  debug: { sources: ["file", "problems", "terminal", "check"], files: ["editor", "saved", "error"], check: "fresh" },
  // That run + the file its error points to. The output is the subject here, so it may take more room.
  terminal: { sources: ["terminal", "file"], files: ["error"], caps: { terminal: { chars: 3000, share: 0.5 } } },
  problem: { sources: ["file", "problems"], files: ["requested"] },
  code: { sources: ["file", "problems"], files: ["requested", "editor", "saved"], wholeFile: true },
  plan: { sources: [], files: [] }, // only your goal (the project tree needs the Step 4 checkbox, D4)
  git: { sources: ["repo"], files: ["editor", "saved"] }, // a repository's folder (the Pair root comes first)
  teach: { sources: ["file"], files: ["requested", "editor", "saved"] },
  pair: { sources: ["file"], files: ["requested", "editor", "saved"] },
  hint: { sources: ["file"], files: ["requested"] },
  guided: { sources: ["file"], files: ["requested"] },
  screenshot: { sources: ["screen"], files: [] }, // screen text only, and local only (M1)
  watch: { sources: ["screen"], files: [] },
});

const numbered = (n, line) => `${String(n).padStart(3)}| ${line}`;

/**
 * A numbered window of code around lines [start, end] (1-based, real line numbers), at most maxLines lines and
 * maxChars characters, with "… lines X–Y not shown …" markers. Very long lines are cut (and marked). Deterministic.
 * Returns { text, firstLine, lastLine, totalLines, originalChars, includedChars, truncated, cutLines }.
 */
export function windowCode(content, { start = 1, end = start, maxLines = SOURCE_CAPS.file.lines, maxChars = Infinity, lineChars = SOURCE_CAPS.file.lineChars } = {}) {
  const lines = String(content).split(/\r?\n/);
  const total = lines.length;
  let cutLines = 0;
  const shown = lines.map((line, i) => {
    if (line.length <= lineChars) return numbered(i + 1, line);
    cutLines++;
    return numbered(i + 1, `${line.slice(0, lineChars)} …(line cut)`);
  });
  const marker = (a, b) => `    … ${a === b ? `line ${a}` : `lines ${a}–${b}`} not shown …`;
  const lo = Math.min(Math.max(1, start), total);
  const hi = Math.min(Math.max(lo, end), total);
  const cost = (first, last) => {
    let chars = 0;
    for (let i = first; i <= last; i++) chars += shown[i - 1].length + 1;
    if (first > 1) chars += marker(1, first - 1).length + 1;
    if (last < total) chars += marker(last + 1, total).length + 1;
    return chars;
  };
  let first = lo;
  let last = lo;
  // The focus lines first (as many as fit), then grow evenly around them.
  while (last < hi && last - first + 1 < maxLines && cost(first, last + 1) <= maxChars) last++;
  if (cost(first, last) > maxChars) return { text: "", firstLine: 0, lastLine: 0, totalLines: total, originalChars: String(content).length, includedChars: 0, truncated: true, cutLines };
  let grew = true;
  while (grew && last - first + 1 < maxLines) {
    grew = false;
    if (first > 1 && cost(first - 1, last) <= maxChars) { first--; grew = true; }
    if (last < total && last - first + 1 < maxLines && cost(first, last + 1) <= maxChars) { last++; grew = true; }
  }
  const parts = [];
  if (first > 1) parts.push(marker(1, first - 1));
  parts.push(...shown.slice(first - 1, last));
  if (last < total) parts.push(marker(last + 1, total));
  const text = parts.join("\n");
  return { text, firstLine: first, lastLine: last, totalLines: total, originalChars: String(content).length, includedChars: text.length, truncated: first > 1 || last < total || cutLines > 0, cutLines };
}

/** Keeps at most maxChars characters, from the start or the end, with a marker. { text, originalChars, includedChars, truncated }. */
export function clipText(text, maxChars, { keep = "start" } = {}) {
  const s = String(text ?? "");
  if (s.length <= maxChars) return { text: s, originalChars: s.length, includedChars: s.length, truncated: false };
  const room = Math.max(0, Math.floor(maxChars) - 50); // 50 characters are kept for the marker and its line break
  if (room === 0) return { text: "", originalChars: s.length, includedChars: 0, truncated: true };
  const note = `…(${s.length - room} characters not shown)…`; // the exact number removed
  const kept = keep === "end" ? `${note}\n${s.slice(-room)}` : `${s.slice(0, room)}\n${note}`;
  return { text: kept, originalChars: s.length, includedChars: kept.length, truncated: true };
}

const newRecord = (id, now) => ({
  id, lastSeq: 0, lastSeenAt: now, focused: false, focusGainedAt: null, workspaceFolders: [], editor: { state: "none" }, terminalRuns: [],
});

export class WorkContext {
  /**
   * root: CODE_HERO. maxFileKB: bigger editor contents are kept by name only. disconnectMs: a window silent for longer
   * is disconnected (60 s). now: the clock (tests pass a fake one). analyze(file, content): the code reader's facts.
   */
  constructor({ root, maxFileKB = 60, disconnectMs = 60_000, now = Date.now, analyze = null } = {}) {
    this.root = path.resolve(root);
    this.maxFileKB = maxFileKB;
    this.disconnectMs = disconnectMs;
    this.now = now;
    this.analyze = analyze;
    this.sessions = new Map();     // protocol-2 windows
    this.tombstones = new Map();   // id -> last seq of a removed window, so its old messages can't be replayed
    this.legacy = { ...newRecord(LEGACY, -Infinity), lastSeq: null };
    this.protocol2Seen = false;    // C1: once a protocol-2 window connected, legacy messages are never used again...
    this.legacyAllowed = false;    // ...unless you explicitly choose the older extension (or restart Kiritan)
    this.activeId = null;
    this.focusFloor = -Infinity;   // the focus time of the latest active window: an older focus can never win back
    this.lastSaved = null;         // D1: { file, at }
    this.runsReceived = 0;         // orders terminal runs that arrive in the same millisecond
    this.checkCache = new Map();   // M2 Step 3 (D5, C3): typed-question lesson checks, key → { evidence, at }, last 20
  }

  // ---------- Connection and the active source ----------

  connected(rec, now = this.now()) {
    return Boolean(rec) && now - rec.lastSeenAt <= this.disconnectMs;
  }

  /** The window whose editor counts right now, or null. */
  source(now = this.now()) {
    if (this.legacyAllowed && this.connected(this.legacy, now)) return this.legacy;
    if (!this.protocol2Seen) return this.connected(this.legacy, now) ? this.legacy : null;
    const active = this.activeId ? this.sessions.get(this.activeId) : null;
    return active && this.connected(active, now) ? active : null;
  }

  isConnected(now = this.now()) {
    return Boolean(this.source(now));
  }

  /** The active window's editor, only when it's live (a shareable file that exists). Otherwise null. */
  activeEditor(now = this.now()) {
    const src = this.source(now);
    return src && src.editor.state === "live" ? src.editor : null;
  }

  /** What the editor state is right now, without contents: { state, source, reason }. */
  editorState(now = this.now()) {
    const src = this.source(now);
    if (src) return { state: src.editor.state, source: src.id === LEGACY ? "legacy" : "protocol-2", reason: src.editor.reason ?? null };
    const legacyMode = !this.protocol2Seen || this.legacyAllowed;
    if (legacyMode) return { state: Number.isFinite(this.legacy.lastSeenAt) ? "disconnected" : "none", source: null, reason: Number.isFinite(this.legacy.lastSeenAt) ? "VS Code went silent" : "VS Code hasn't connected" };
    if (this.activeId && this.sessions.has(this.activeId)) return { state: "disconnected", source: null, reason: "the active window went silent" };
    return { state: Number.isFinite(this.focusFloor) ? "disconnected" : "none", source: null, reason: Number.isFinite(this.focusFloor) ? "the active window closed: click into a VS Code window" : "no VS Code window has focus yet" };
  }

  /** The workspace folders of the window Kiritan knows about (the active one, or the legacy one), even if silent. */
  knownWorkspaceFolders() {
    if (!this.protocol2Seen || this.legacyAllowed) return this.legacy.workspaceFolders;
    const active = this.activeId ? this.sessions.get(this.activeId) : null;
    return active ? active.workspaceFolders : [];
  }

  legacyStatus(now = this.now()) {
    return { seen: Number.isFinite(this.legacy.lastSeenAt), connected: this.connected(this.legacy, now), blocked: this.protocol2Seen && !this.legacyAllowed, allowed: this.legacyAllowed };
  }

  /** C1: your explicit choice to use the older extension again (until Kiritan restarts). */
  allowLegacy() {
    this.legacyAllowed = true;
  }

  // ---------- Sessions ----------

  lastSeqOf(id) {
    return this.sessions.get(id)?.lastSeq ?? this.tombstones.get(id) ?? 0;
  }

  // Finds, revives or creates a window. At most MAX_SESSIONS: the least recently seen one is evicted.
  sessionFor(id, now) {
    let rec = this.sessions.get(id);
    if (rec) return rec;
    if (this.sessions.size >= MAX_SESSIONS) {
      const oldest = [...this.sessions.values()].sort((a, b) => a.lastSeenAt - b.lastSeenAt)[0];
      this.remove(oldest.id);
    }
    rec = newRecord(id, now);
    if (this.tombstones.has(id)) {
      rec.lastSeq = this.tombstones.get(id);
      this.tombstones.delete(id);
    }
    this.sessions.set(id, rec);
    return rec;
  }

  remove(id) {
    const rec = this.sessions.get(id);
    if (!rec) return false;
    this.sessions.delete(id);
    this.tombstones.set(id, rec.lastSeq);
    if (this.tombstones.size > MAX_TOMBSTONES) this.tombstones.delete(this.tombstones.keys().next().value);
    if (this.activeId === id) this.activeId = null; // no automatic switch to another window
    return true;
  }

  /** A sign of life (any bridge request). sessionId null = the old extension (no session header). */
  heartbeat(sessionId = null) {
    const now = this.now();
    if (sessionId == null) {
      this.legacy.lastSeenAt = now;
      return { legacy: true };
    }
    validateSessionId(sessionId);
    this.sessionFor(sessionId, now).lastSeenAt = now;
    this.protocol2Seen = true;
    return { legacy: false };
  }

  // Accepts a protocol-2 message's seq (the caller has already validated everything else). Returns the window or null.
  accept(env, now) {
    if (env.seq <= this.lastSeqOf(env.session)) return null;
    const rec = this.sessionFor(env.session, now);
    rec.lastSeq = env.seq;
    rec.lastSeenAt = now;
    this.protocol2Seen = true;
    return rec;
  }

  // ---------- Editor ----------

  /** POST /context. Returns { applied, reason, affectsActive }. Throws ContextMessageError (400) for a bad message. */
  receiveContext(raw, { headerSession = null } = {}) {
    const now = this.now();
    const env = readEnvelope(raw, { headerSession });
    if (!env) return this.receiveLegacyContext(raw, now);

    // 1. Validate everything first: an invalid message changes nothing.
    const state = raw.state === undefined ? "live" : raw.state; // only a missing state means live (null is malformed)
    if (!EDITOR_STATES.has(state)) fail("state must be live, unshared or none.");
    let editor;
    if (state === "live") {
      const file = validateFilePath(raw.file);
      validateFileUri(raw.uri, file); // M2 Step 2: the URI and the path must name the same file:// document
      if (raw.exists !== undefined && typeof raw.exists !== "boolean") fail("exists must be true or false.");
      if (raw.exists === false) {
        editor = { state: "deleted", file, updatedAt: now }; // no content kept: a deleted file is never used
      } else {
        const fields = cleanEditorFields(raw, this.maxFileKB);
        fields.diagnostics = checkProvenance(raw, fields); // content, hash, size, selection, cursor, problems agree
        editor = { state: "live", file, exists: raw.exists === true ? true : null, ...fields, bytes: raw.bytes, analysis: null, updatedAt: now };
      }
    } else {
      // No path, no content: an unshared file (a secret file, an untitled document, paused sharing) or no editor.
      editor = state === "unshared"
        ? { state, reason: UNSHARED_REASONS.has(raw.reason) ? raw.reason : "unknown", updatedAt: now }
        : { state, updatedAt: now };
    }
    // Workspace folders are the window's claim: too-broad ones (a drive, your home, a secret folder) are dropped.
    const folders = raw.workspaceFolders === undefined ? null : cleanWorkspaceFolders(raw.workspaceFolders).filter((f) => !isTooBroadWorkspace(f));

    // 2. Order: only a newer seq of THIS window counts.
    const rec = this.accept(env, now);
    if (!rec) return { applied: false, reason: "stale", affectsActive: false };
    if (editor.state === "live") editor.analysis = this.analyze?.(editor.file, editor.content) ?? null; // only for an accepted message
    rec.editor = editor; // the whole state is replaced: an older file, selection or problems never survive
    if (folders) rec.workspaceFolders = folders;
    if (editor.state === "live") {
      editor.workspaceFolders = rec.workspaceFolders; // what older callers read from the editor
      // Which reported folder holds the file (null: a file outside the workspace). Recorded, never trusted by itself.
      editor.workspaceFolder = rec.workspaceFolders.find((f) => insideOrSame(f, editor.file)) ?? null;
    }
    return { applied: true, affectsActive: this.source(now)?.id === rec.id };
  }

  receiveLegacyContext(raw, now) {
    const file = validateFilePath(raw.file);
    const fields = cleanEditorFields(raw, this.maxFileKB);
    const folders = cleanWorkspaceFolders(raw.workspaceFolders ?? []);
    this.legacy.lastSeenAt = now; // still a sign of life (shown as "an older extension is sending context"), even when blocked
    if (this.protocol2Seen && !this.legacyAllowed) return { applied: false, reason: "legacy-blocked", affectsActive: false };
    // Arrival order (the old extension has no seq). exists: unknown (it can't say).
    this.legacy.editor = { state: "live", file, exists: null, ...fields, analysis: this.analyze?.(file, fields.content) ?? null, workspaceFolders: folders, updatedAt: now };
    this.legacy.workspaceFolders = folders;
    return { applied: true, affectsActive: this.source(now) === this.legacy };
  }

  /** POST /focus (protocol 2 only). Returns { applied, reason, activeChanged }. */
  receiveFocus(raw, { headerSession = null } = {}) {
    const now = this.now();
    const env = readEnvelope(raw, { headerSession });
    if (!env) fail("Focus messages need protocol 2.");
    if (typeof raw.focused !== "boolean") fail("focused must be true or false.");
    if (raw.focusAt !== undefined && !(typeof raw.focusAt === "number" && Number.isFinite(raw.focusAt))) fail("focusAt must be a time in milliseconds.");
    const rec = this.accept(env, now);
    if (!rec) return { applied: false, reason: "stale", activeChanged: false };
    const before = this.activeId;
    if (raw.focused) {
      // The window's own clock (same machine), if it's believable; otherwise the time it arrived.
      const at = raw.focusAt !== undefined && raw.focusAt >= now - FOCUS_PAST_MS && raw.focusAt <= now + FOCUS_FUTURE_MS ? raw.focusAt : now;
      rec.focused = true;
      rec.focusGainedAt = Math.max(rec.focusGainedAt ?? -Infinity, at);
      // Compared by focus time, never by seq. Equal times: the later arrival wins. Older: it never becomes active.
      if (at >= this.focusFloor) {
        this.activeId = rec.id;
        this.focusFloor = at;
      }
    } else {
      rec.focused = false; // losing focus (to Kiritan, say) never clears the active window
    }
    return { applied: true, activeChanged: before !== this.activeId };
  }

  /**
   * Removes windows silent for longer than disconnectMs, and forgets the old extension's editor when it goes silent.
   * Returns { removed, activeCleared, legacyDisconnected }.
   */
  sweep(now = this.now()) {
    const hadActive = this.activeId;
    const removed = [];
    for (const rec of [...this.sessions.values()]) {
      if (!this.connected(rec, now)) {
        this.remove(rec.id);
        removed.push(rec.id);
      }
    }
    let legacyDisconnected = false;
    if (Number.isFinite(this.legacy.lastSeenAt) && !this.connected(this.legacy, now) && this.legacy.editor.state !== "disconnected") {
      this.legacy.editor = { state: "disconnected", updatedAt: now }; // its content is not kept
      legacyDisconnected = true;
    }
    for (const rec of [this.legacy, ...this.sessions.values()]) rec.terminalRuns = this.freshRuns(rec, now);
    return { removed, activeCleared: Boolean(hadActive) && !this.activeId, legacyDisconnected };
  }

  /**
   * Compatibility for code and tests written before M2 (mentor.editorConnected = true/false): true is a sign of life
   * from the current window, false makes it silent (as if it disconnected).
   */
  simulateConnection(value) {
    const now = this.now();
    const target = !this.protocol2Seen || this.legacyAllowed ? this.legacy : (this.activeId ? this.sessions.get(this.activeId) : null);
    if (!target) return;
    target.lastSeenAt = value ? now : -Infinity;
  }

  // ---------- Terminal ----------

  freshRuns(rec, now) {
    return rec.terminalRuns.filter((run) => now - run.at <= TERMINAL_RETENTION_MS);
  }

  /** POST /terminal. Returns { applied, reason, run }. The run is tagged with its window and workspace folder. */
  addTerminalRun(raw, { headerSession = null } = {}) {
    const now = this.now();
    const env = readEnvelope(raw, { headerSession });
    const commandLine = typeof raw.commandLine === "string" ? raw.commandLine.slice(0, 500) : "";
    if (!commandLine) {
      if (env) fail("A terminal run needs its command line.");
      return { applied: false, reason: "empty" }; // the old extension: ignored, as before
    }
    const cwd = typeof raw.cwd === "string" && raw.cwd.length <= MAX_PATH_LENGTH && !raw.cwd.includes("\0") && path.isAbsolute(raw.cwd) ? path.resolve(raw.cwd) : "";
    const exitCode = Number.isInteger(raw.exitCode) ? raw.exitCode : null;
    const output = typeof raw.output === "string" ? raw.output.slice(-6000) : "";
    let rec;
    if (env) {
      rec = this.accept(env, now);
      if (!rec) return { applied: false, reason: "stale" };
    } else {
      this.legacy.lastSeenAt = now;
      if (this.protocol2Seen && !this.legacyAllowed) return { applied: false, reason: "legacy-blocked" };
      rec = this.legacy;
    }
    const workspaceFolder = cwd ? rec.workspaceFolders.find((f) => insideOrSame(f, cwd)) ?? null : null;
    const run = { session: rec.id, commandLine, cwd, exitCode, output, at: now, order: ++this.runsReceived, workspaceFolder };
    rec.terminalRuns = [...this.freshRuns(rec, now), run].slice(-MAX_TERMINAL_RUNS_PER_SESSION);
    return { applied: true, run };
  }

  /**
   * D2: the newest run that may go with a question or Debug: it FAILED (a non-zero exit code), it's at most 10 minutes
   * old, it came from the active window, and its folder is inside that window's current workspace. Otherwise null.
   */
  eligibleTerminalRun(now = this.now()) {
    const src = this.source(now);
    if (!src) return null;
    src.terminalRuns = this.freshRuns(src, now);
    for (const run of [...src.terminalRuns].reverse()) {
      if (!Number.isInteger(run.exitCode) || run.exitCode === 0 || !run.cwd) continue;
      if (src.workspaceFolders.some((f) => insideOrSame(f, run.cwd))) return run;
    }
    return null;
  }

  /** The newest run from any window (for display and older callers). Never used to attach context. */
  latestTerminalRun(now = this.now()) {
    const runs = [this.legacy, ...this.sessions.values()].flatMap((rec) => this.freshRuns(rec, now));
    return runs.sort((a, b) => a.order - b.order).at(-1) ?? null;
  }

  // ---------- D1: the last file saved this session ----------

  isApprovedSaveLocation(file) {
    const rel = path.relative(key(this.root), key(file));
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
    return APPROVED_SAVE_DIRS.has(rel.split(path.sep)[0]);
  }

  /** A file was saved. Only files in lessons/ or projects/ that exist (and aren't secret files) count. */
  noteSaved(file) {
    if (typeof file !== "string" || !path.isAbsolute(file)) return false;
    const resolved = path.resolve(file);
    if (isSensitivePath(resolved) || !this.isApprovedSaveLocation(resolved) || !fs.existsSync(resolved)) return false;
    this.lastSaved = { file: resolved, at: this.now() };
    return true;
  }

  /** A file disappeared (deleted or renamed). */
  noteDeleted(file) {
    if (this.lastSaved && key(this.lastSaved.file) === key(file) && !fs.existsSync(this.lastSaved.file)) this.lastSaved = null;
  }

  clearSaved() {
    this.lastSaved = null;
  }

  /** The D1 file, checked again right now: it must still exist. Otherwise null (never a guess). */
  lastSavedFile() {
    if (!this.lastSaved) return null;
    if (!fs.existsSync(this.lastSaved.file)) {
      this.lastSaved = null;
      return null;
    }
    return this.lastSaved.file;
  }

  // ---------- M2 Step 3: assembling a task's context ----------

  /**
   * One file's content for a task. From the active window's validated editor when it's that file; otherwise from
   * disk, but only inside CODE_HERO and never a file that might contain secrets. Never from an unvalidated message:
   * a VS Code command's own copy of the content isn't used. A file too big to share has no content (name only).
   * Returns { file, content, from: "editor"|"disk", chosen } or { file, content: null, reason, chosen }.
   */
  resolveFile(file, { read = null, chosen = "requested", now = this.now() } = {}) {
    if (typeof file !== "string" || !path.isAbsolute(file)) return { file: null, content: null, reason: "no file", chosen };
    const resolved = path.resolve(file);
    if (isSensitivePath(resolved)) return { file: resolved, content: null, reason: "it might contain secrets, so it's never read", chosen };
    const e = this.activeEditor(now);
    if (e && key(e.file) === key(resolved)) {
      return typeof e.content === "string"
        ? { file: e.file, content: e.content, from: "editor", chosen, editor: e }
        : { file: e.file, content: null, reason: TOO_BIG, chosen, editor: e };
    }
    if (!insideOrSame(this.root, resolved) || key(resolved) === key(this.root)) {
      return { file: resolved, content: null, reason: "outside CODE_HERO and not the active VS Code file", chosen };
    }
    if (typeof read !== "function") return { file: resolved, content: null, reason: "no way to read it here", chosen };
    try {
      return { file: resolved, content: read(resolved), from: "disk", chosen };
    } catch {
      return { file: resolved, content: null, reason: "it couldn't be read", chosen };
    }
  }

  /**
   * The first file available from these places, in order (editor, saved, requested, error), each re-checked now.
   * Returns { file: resolveFile's answer or null, skipped: [{ source, reason }] }. A file too big to share counts
   * (by name only); a secret file, or one outside CODE_HERO that isn't the active VS Code file, never does.
   */
  pickFile(order, { file = null, errorFile = null, run = null, codeTypes = null, read = null, now = this.now() } = {}) {
    const skipped = [];
    for (const from of order) {
      let candidate = null;
      if (from === "editor") {
        const e = this.activeEditor(now);
        if (!e) { skipped.push({ source: "file:editor", reason: "no live file in the active VS Code window" }); continue; }
        candidate = this.resolveFile(e.file, { read, chosen: "editor", now });
      } else if (from === "saved") {
        const saved = this.lastSavedFile();
        if (!saved) { skipped.push({ source: "file:saved", reason: "nothing saved this session" }); continue; }
        candidate = this.resolveFile(saved, { read, chosen: "saved", now });
      } else if (from === "requested") {
        if (!file) continue;
        candidate = this.resolveFile(file, { read, chosen: "requested", now });
      } else if (from === "error") {
        if (!errorFile || !run) continue;
        if (run.workspaceFolder && !insideOrSame(run.workspaceFolder, errorFile)) {
          skipped.push({ source: "file:error", reason: "the file the error points to is outside that run's workspace" });
          continue;
        }
        candidate = this.resolveFile(errorFile, { read, chosen: "error", now });
      }
      if (!candidate) continue;
      if (codeTypes && candidate.file && !codeTypes.includes(path.extname(candidate.file).toLowerCase())) {
        skipped.push({ source: `file:${from}`, reason: "not a code file" });
        continue;
      }
      if (candidate.content === null && candidate.reason !== TOO_BIG) {
        skipped.push({ source: `file:${from}`, reason: candidate.reason });
        continue;
      }
      return { file: candidate, skipped };
    }
    return { file: null, skipped };
  }

  /** True while `run` is still one the active window may attach (D2: failed, ≤ 10 min, its own workspace). */
  isEligibleRun(run, now = this.now()) {
    if (!run) return false;
    const src = this.source(now);
    if (!src || run.session !== src.id) return false;
    src.terminalRuns = this.freshRuns(src, now);
    if (!src.terminalRuns.includes(run)) return false;
    return Number.isInteger(run.exitCode) && run.exitCode !== 0 && Boolean(run.cwd) && src.workspaceFolders.some((f) => insideOrSame(f, run.cwd));
  }

  /**
   * THE context for one AI task (docs/m2-plan.md, Step 3). Picks sources by the task's recipe, re-checks that each is
   * still eligible, fits them into the request's budget, and says exactly what was included, excluded and cut.
   *   options: exclude (sources to leave out of this one request), file (a file the task names), errorFile + run
   *   (terminal), selection ({ text, startLine, endLine }: a selection a command named; used only if it's part of
   *   the shared file), problem (the one problem the 💡 button explains), lessonText (review), center (lines to show),
   *   codeTypes (file extensions the task accepts), contextTokens + answerTokens (the request's num_ctx and answer
   *   room), reserveText (the prompt's fixed parts: rules, template, your question), read (reads a CODE_HERO file),
   *   checkSettings (what a lesson check depends on, for the cache key).
   * Returns { task, file, code, selection, problems, cursor, dirty, terminal, lesson, check, checkKey, room,
   * included, excluded, truncated, budget }. file.content is the whole file, for checks and tests that run HERE; only
   * `code` (a numbered window) goes into the prompt.
   */
  assemble(task, {
    exclude = [], file = null, errorFile = null, run = null, selection = null, problem = null, lessonText = "", center = null,
    codeTypes = null, contextTokens = 4096, answerTokens = 500, reserveText = "", read = null, checkSettings = null,
  } = {}) {
    const recipe = RECIPES[task];
    if (!recipe) throw new Error(`Unknown task "${task}": nothing is attached to an unknown task.`);
    const now = this.now();
    const left = new Set(Array.isArray(exclude) ? exclude : []);
    const out = {
      task, file: null, code: null, selection: null, problems: [], cursor: null, dirty: false, terminal: null, lesson: null,
      check: "none", checkKey: null, room: { evidence: 0 }, included: [], excluded: [], truncated: [], budget: null,
    };
    const wants = (source) => {
      if (!recipe.sources.includes(source)) return false;
      if (left.has(source)) { out.excluded.push({ source, reason: "left out of this request" }); return false; }
      return true;
    };
    const promptTokens = Math.floor((contextTokens - answerTokens) * BUDGET_SAFETY);
    const reserveTokens = estimateTokens(reserveText);
    let room = Math.max(0, promptTokens - reserveTokens); // tokens left for this request's sources
    out.budget = { contextTokens, answerTokens, promptTokens, reserveTokens, usedTokens: reserveTokens };
    const spend = (text) => {
      const tokens = estimateTokens(text);
      room = Math.max(0, room - tokens);
      out.budget.usedTokens += tokens;
    };
    const noteCut = (source, clip, detail = "") => {
      if (clip.truncated) out.truncated.push({ source, originalChars: clip.originalChars, includedChars: clip.includedChars, ...(detail ? { detail } : {}) });
    };
    const capFor = (name) => {
      const cap = recipe.caps?.[name] ?? SOURCE_CAPS[name];
      return Math.min(cap.chars, charsFor(Math.floor(room * cap.share)));
    };

    // 1. The file, from the first place the recipe allows that has one (eligibility checked NOW).
    if (recipe.files.length && (recipe.sources.includes("file") || task === "explain" || task === "git")) {
      const picked = this.pickFile(recipe.files, { file, errorFile, run, codeTypes, read, now });
      out.file = picked.file;
      out.excluded.push(...picked.skipped);
    }
    const fileText = typeof out.file?.content === "string" ? out.file.content : null;
    const editor = out.file?.from === "editor" ? out.file.editor : null;
    if (editor) {
      out.cursor = editor.cursor?.line ?? null;
      out.dirty = Boolean(editor.dirty);
    }

    // 2. The selection: the editor's own (validated), or one a command named, but only if it's part of that file.
    let sel = null;
    if (wants("selection")) {
      const named = selection && typeof selection.text === "string" && selection.text.trim() ? selection : null;
      if (named && fileText !== null && !fileText.includes(named.text)) {
        if (task === "explain") {
          // Explain the code alone: never pair it with a file it doesn't belong to (the code itself IS the request).
          out.excluded.push({ source: "file", reason: "the selected code isn't part of that file, so the file isn't named" });
          out.file = null;
          sel = named;
        } else {
          out.excluded.push({ source: "selection", reason: "the selected code isn't part of the shared file" });
          if (editor?.selection) sel = editor.selection;
        }
      } else if (named && fileText === null && task !== "explain") {
        // A question's selection is only used when it can be checked against the shared file (protocol-2 provenance).
        out.excluded.push({ source: "selection", reason: "there's no shared file to check the selection against" });
      } else if (named) sel = named; // explain: the selected code IS the request, like a question's own text
      else if (editor?.selection) sel = editor.selection;
    }

    // 3. Problems: VS Code's, only for the editor's own file (or the one the 💡 button names, if it's still there).
    if (wants("problems") && editor) {
      let list = editor.diagnostics ?? [];
      if (problem) list = list.filter((d) => d.line === problem.line && d.message === problem.message);
      if (problem && !list.length) out.excluded.push({ source: "problems", reason: "that problem isn't in VS Code's current list any more" });
      const cap = capFor("problems");
      const kept = [];
      let chars = 0;
      for (const d of list.slice(0, SOURCE_CAPS.problems.count)) {
        const size = d.message.length + 30;
        if (chars + size > cap) break;
        kept.push(d);
        chars += size;
      }
      if (kept.length < list.length) out.truncated.push({ source: "problems", originalChars: list.length, includedChars: kept.length, detail: `${kept.length} of ${list.length} problems` });
      out.problems = kept;
      if (kept.length) { out.included.push("problems"); spend(kept.map((d) => d.message).join("\n") + " ".repeat(30 * kept.length)); }
    }

    // 4. Terminal: an eligible failed run of the active window (D2), or the run this task explains, if still eligible.
    if (wants("terminal")) {
      const chosenRun = task === "terminal" ? run : this.eligibleTerminalRun(now);
      if (task === "terminal" && !this.isEligibleRun(chosenRun, now)) {
        out.excluded.push({ source: "terminal", reason: "that run isn't eligible any more (another window, another workspace, or older than 10 minutes)" });
      } else if (chosenRun) {
        const clip = clipText(chosenRun.output, capFor("terminal"), { keep: "end" }); // errors are at the end
        noteCut("terminal", clip, "the end of the output is kept");
        out.terminal = { run: chosenRun, output: clip.text, ...clip };
        out.included.push("terminal");
        spend(`${chosenRun.commandLine}\n${clip.text}`);
      }
    }

    // 5. The lesson text (review), and room for the check's evidence (filled in after the check runs).
    if (wants("lesson") && lessonText) {
      const clip = clipText(lessonText, capFor("lesson"));
      noteCut("lesson", clip);
      out.lesson = clip;
      out.included.push("lesson");
      spend(clip.text);
    }
    if (recipe.check && wants("check") && fileText !== null) {
      out.check = recipe.check;
      out.room.evidence = capFor("evidence");
      room = Math.max(0, room - Math.ceil(out.room.evidence / CHARS_PER_TOKEN));
      if (recipe.check === "cached") out.checkKey = this.checkKey(out.file.file, fileText, checkSettings);
    }

    // 6. The file's window gets what's left. A selection inside that window isn't repeated as separate text.
    if (fileText !== null && wants("file")) {
      const focus = sel?.startLine ? [sel.startLine, sel.endLine ?? sel.startLine]
        : center ? [center[0], center[1] ?? center[0]]
          : problem?.line ? [problem.line, problem.line]
            : out.cursor ? [out.cursor, out.cursor] : [1, 1];
      if (recipe.wholeFile) {
        // Code with me rewrites the WHOLE file, so a part of it would be dangerous: all of it fits, or the task refuses.
        const need = estimateTokens(fileText);
        if (need > room) {
          out.excluded.push({ source: "file", reason: `too big for the local model to rewrite in one request (about ${need} tokens; room for ${room})` });
        } else {
          const totalLines = fileText.split(/\r?\n/).length;
          out.code = { text: fileText, raw: true, firstLine: 1, lastLine: totalLines, totalLines, originalChars: fileText.length, includedChars: fileText.length, truncated: false, cutLines: 0 };
          out.included.push("file");
          spend(fileText);
        }
      } else {
        let win = windowCode(fileText, { start: focus[0], end: focus[1], maxChars: charsFor(room) });
        const selInside = sel?.startLine && win.firstLine && sel.startLine >= win.firstLine && (sel.endLine ?? sel.startLine) <= win.lastLine;
        if (sel && !selInside) win = windowCode(fileText, { start: focus[0], end: focus[1], maxChars: charsFor(room) - Math.min(capFor("selection"), sel.text.length + 60) });
        if (win.text) {
          out.code = win;
          out.included.push("file");
          spend(win.text);
          if (win.truncated) out.truncated.push({ source: "file", originalChars: win.originalChars, includedChars: win.includedChars, detail: `lines ${win.firstLine}–${win.lastLine} of ${win.totalLines}${win.cutLines ? `, ${win.cutLines} long line(s) cut` : ""}` });
        } else {
          out.excluded.push({ source: "file", reason: "no room left in this request" });
        }
      }
    }
    if (sel) {
      const startLine = Number.isInteger(sel.startLine) ? sel.startLine : null;
      const endLine = Number.isInteger(sel.endLine) ? sel.endLine : startLine;
      const inFile = Boolean(out.code && startLine && startLine >= out.code.firstLine && endLine <= out.code.lastLine);
      if (inFile) {
        out.selection = { text: null, startLine, endLine, inFile: true, originalChars: sel.text.length, includedChars: 0, truncated: false };
      } else {
        const clip = clipText(sel.text, task === "explain" ? charsFor(room) : capFor("selection"));
        noteCut("selection", clip);
        out.selection = { text: clip.text, startLine, endLine, inFile: false, ...clip };
        spend(clip.text);
      }
      out.included.push("selection");
    }
    return out;
  }

  // ---------- M2 Step 3: the lesson-check cache (D5, C3): typed questions only, memory only, the last 20 ----------

  /** The cache key: the file, a hash of its exact content, and everything the check depends on (settings). */
  checkKey(file, content, settings = null) {
    return sha256(JSON.stringify([key(file), sha256(content), settings]));
  }

  /** A remembered check for exactly this key, or null. A hit becomes the most recent entry. */
  cachedCheck(checkKey) {
    const hit = this.checkCache.get(checkKey);
    if (!hit) return null;
    this.checkCache.delete(checkKey);
    this.checkCache.set(checkKey, hit);
    return { evidence: structuredClone(hit.evidence), at: hit.at }; // a copy: a caller can't change what's remembered
  }

  /** Remembers a FRESH check's result (never one that was itself cached). Keeps the 20 most recent. */
  rememberCheck(checkKey, evidence) {
    if (!checkKey || !evidence || evidence.cached) return;
    this.checkCache.delete(checkKey);
    this.checkCache.set(checkKey, { evidence: structuredClone(evidence), at: this.now() });
    while (this.checkCache.size > MAX_CHECK_CACHE) this.checkCache.delete(this.checkCache.keys().next().value);
  }

  // ---------- For tests: the whole state (contents included), never logged ----------

  stateForTests() {
    const rec = (r) => ({ id: r.id, lastSeq: r.lastSeq, lastSeenAt: r.lastSeenAt, focused: r.focused, focusGainedAt: r.focusGainedAt, workspaceFolders: r.workspaceFolders, editor: r.editor, terminalRuns: r.terminalRuns });
    return JSON.parse(JSON.stringify({
      sessions: [...this.sessions.values()].map(rec),
      tombstones: [...this.tombstones.entries()],
      legacy: rec(this.legacy),
      protocol2Seen: this.protocol2Seen,
      legacyAllowed: this.legacyAllowed,
      activeId: this.activeId,
      focusFloor: Number.isFinite(this.focusFloor) ? this.focusFloor : null,
      lastSaved: this.lastSaved,
      checkCache: [...this.checkCache.values()].map((v) => ({ at: v.at, evidence: v.evidence })),
    }));
  }
}
