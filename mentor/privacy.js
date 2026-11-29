// Privacy (M0): finding and hiding secrets. One place, used by everything that sends or saves text.
//
//   scanSecrets(text)        where secrets are: [{ rule, label, line }]. NEVER the value itself.
//   redactSecrets(text)      one-way: "[secret hidden: Groq API key]". For logs, errors and audit details.
//   placeholderSecrets(...)  one-way placeholders for AI requests: ⟦REDACTED:groq-key#1⟧. The same secret gets
//                            the same number inside ONE request, so the AI can still reason about it.
//                            No lookup table is kept: a placeholder can never be turned back into the secret.
//   containsPlaceholder()    true when AI output copied a placeholder (such proposals are blocked, M0 Step 2).
//   protectMessages()        every AI request goes through this (core.askAI): placeholders + the prompt rule.
//   moveSecretsToEnv()       the safe way out of a blocked proposal: process.env.NAME + .env.example lines.
//                            It NEVER puts a real secret back; you type the real value into .env yourself.
//   scrubText / scrubDeep    for anything saved to disk: secrets hidden, and (optionally) your home folder → "~".
//
// LIMITS (pattern matching can reduce risk, never remove it):
//   - Misses: unknown key formats, a plain password in an ordinary variable, secrets split across strings or
//     encoded (base64), text inside images, and personal data like names (a different problem).
//   - Over-matches sometimes: a harmless string may be hidden. That's the safe direction.
//   - Known exact values (registerKnownSecrets) are always caught, whatever their format.
//   The real defense is keeping secrets in .env, never in code. This is the safety net.

import os from "node:os";
import { parseEnv } from "node:util";

// Values that are clearly examples, not secrets (used in docs and .env.example).
// "${...}" anywhere means code INTERPOLATION (like postgres://u:${process.env.DB_PASS}@h), which is the
// right way to do it, not a literal secret (found by the first-commit dry run, 2026-11-28).
// ⟦REDACTED:...⟧ is Kiritan's own placeholder: it replaced a secret, it isn't one.
// An environment variable NAME (ALL_CAPS_WITH_UNDERSCORES, like "GROQ_API_KEY") is a name, not a value:
// { keyEnv: "OPENAI_API_KEY" } is normal code (found when privacy.js flagged its own name table, Step 2).
// Trade-off (precision vs recall): a real password written like THAT_ONE would be missed.
// ENV_NAME_VALUE is case-SENSITIVE on purpose: live_tok_9f2k (lower case) is still treated as a secret.
// CODE_NAME_VALUE: letters-only camelCase or kebab-case words are names in code (a localStorage key "authToken",
// a header "x-auth-token"), not secrets (Step 2 self-review). "mysecret" and "keyboard cat" are still caught.
const PLACEHOLDER_VALUE = /your[-_]?(key|password|token|secret)|YOUR-PASSWORD|pick-a-password|your-new-password|placeholder|example|changeme-placeholder|xxxx|\*{3,}|\.\.\.|…|^<.*>$|\$\{|^process\.env|⟦REDACTED:/i;
const ENV_NAME_VALUE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const CODE_NAME_VALUE = /^[a-z]+(?:[A-Z][a-z]+)+$|^[a-z]+(?:-[a-z]+)+$/;

// Each rule: id (used in placeholders), label (for people), pattern (global), group = which capture group is
// the secret (0 = the whole match). Order matters: specific formats first.
export const SECRET_RULES = [
  { id: "private-key", label: "private key", group: 0, pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|(?:\\n|\r?\n|[A-Za-z0-9+/= \t])*)/g },
  { id: "url-password", label: "password in a connection URL", group: 1, pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"`]+:([^\s@'"`]+)@/gi },
  { id: "auth-header", label: "Authorization header", group: 2, pattern: /\b(?:Proxy-)?Authorization["']?\s*[:=]\s*["']?(Bearer|Basic|Token)\s+([A-Za-z0-9._~+/=-]{8,})/gi },
  { id: "bearer-token", label: "bearer token", group: 1, pattern: /\bBearer\s+([A-Za-z0-9._~+/-]{20,}=*)/g },
  { id: "anthropic-key", label: "Anthropic API key", group: 0, pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { id: "openai-key", label: "OpenAI API key", group: 0, pattern: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
  { id: "groq-key", label: "Groq API key", group: 0, pattern: /\bgsk_[A-Za-z0-9]{20,}/g },
  { id: "huggingface-token", label: "Hugging Face token", group: 0, pattern: /\bhf_[A-Za-z0-9]{30,}/g },
  { id: "github-token", label: "GitHub token", group: 0, pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g },
  { id: "aws-access-key", label: "AWS access key", group: 0, pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: "aws-secret-key", label: "AWS secret key", group: 1, pattern: /\baws_secret_access_key["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})/gi },
  { id: "google-api-key", label: "Google API key", group: 0, pattern: /\bAIza[0-9A-Za-z_-]{35}/g },
  { id: "slack-token", label: "Slack token", group: 0, pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { id: "stripe-key", label: "Stripe key", group: 0, pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { id: "jwt", label: "JSON Web Token", group: 0, pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  // password = 'example-value', apiKey: "...", JSON "token": "..." (quoted values only: code like
  // password = req.body.password is NOT a secret). Backslashes before quotes are allowed, because JSON inside
  // JSON inside a log line escapes quotes as \" or \\\" (found by the nested-secrets test).
  // Values need 6+ characters: shorter ones were all false alarms in the dry run ("them", "wrong", "7.66s").
  { id: "secret-assignment", label: "hard-coded secret", group: 3, pattern: /\b([A-Za-z0-9_]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key|client[_-]?secret)[A-Za-z0-9_]*)(?:\\*["'])?\s*[:=]\s*\\*(["'`])([^"'`\s\\]{6,})/gi },
  // .env style: DATABASE_PASSWORD=example-value (unquoted, at the start of a line).
  { id: "env-secret", label: "secret in an env-style line", group: 2, pattern: /^[ \t]*(?:export[ \t]+)?([A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|CLIENT_SECRET|DATABASE_URL)[A-Z0-9_]*)[ \t]*=[ \t]*([^\s#'"]{6,})/gm },
];

// Exact secret values from mentor/.env, always hidden. value -> how many owners registered it
// (two Mentors in one test process must not unregister each other's values).
const known = new Map();

/** Registers exact secret values (like the ones in mentor/.env). Short values are ignored (too many false hits). */
export function registerKnownSecrets(values) {
  for (const value of values) {
    const v = String(value ?? "").trim();
    if (v.length >= 6 && !isPlaceholderValue(v)) known.set(v, (known.get(v) ?? 0) + 1);
  }
}

/** Undoes registerKnownSecrets for the same values (Mentor.shutdown). */
export function forgetKnownSecrets(values) {
  for (const value of values) {
    const v = String(value ?? "").trim();
    const count = known.get(v);
    if (count > 1) known.set(v, count - 1);
    else known.delete(v);
  }
}

/** For tests only. */
export function clearKnownSecrets() {
  known.clear();
}

// Names in a .env file whose values are secrets. Other values (PORT=3000, OLLAMA_URL=...) stay visible.
const SECRET_ENV_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIAL/i;

/**
 * The exact secret values in a .env file's text: values of key-like names (GROQ_API_KEY), and the password
 * inside any connection URL (KIRITAN_DATABASE_URL). Placeholders and short values are skipped.
 */
export function knownSecretsFromEnv(text) {
  let entries;
  try {
    entries = parseEnv(String(text ?? ""));
  } catch {
    return [];
  }
  const out = [];
  for (const [name, raw] of Object.entries(entries)) {
    const value = String(raw ?? "").trim();
    const url = value.match(/^[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@]+)@/i);
    if (url) {
      out.push(url[1]);
      try { out.push(decodeURIComponent(url[1])); } catch { /* not URL-encoded */ }
    } else if (SECRET_ENV_NAME.test(name)) {
      out.push(value);
    }
  }
  return [...new Set(out)].filter((v) => v.length >= 6 && !isPlaceholderValue(v));
}

/** "Groq API key" → "a Groq API key", "AWS access key" → "an AWS access key". */
export function withArticle(label) {
  return `${/^[aeiou]/i.test(String(label)) ? "an" : "a"} ${label}`;
}

export function isPlaceholderValue(value) {
  const v = String(value ?? "");
  return PLACEHOLDER_VALUE.test(v);
}

// Rules that match by a variable's NAME (password = "...", NAME=...), not by a known key format: lower confidence.
const GENERIC_RULES = new Set(["secret-assignment", "env-secret"]);

// For the generic rules ONLY: a value that looks like a name in code (GROQ_API_KEY, authToken, x-auth-token).
// Not used for URL passwords or values from mentor/.env, where "mySecretPass" really is a password.
function looksLikeName(value) {
  return ENV_NAME_VALUE.test(value) || CODE_NAME_VALUE.test(value);
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const lineAt = (text, index) => text.slice(0, index).split("\n").length;

// ---------- Secrets written as plain words (M1 Step 4, the learner's decision B) ----------
// "my password is Bear2027z", "api key: abc123xyz789". The rules above need code-like syntax (password = "..."), so such
// a value was only hidden when it ALSO appeared in recognizable code. Now it's found in the PROSE of every AI request
// (protectMessages) and of everything written to disk (scrubText). Prose = outside Kiritan's attachment blocks
// (<<< ... >>>) and code blocks (```), so code sent to the AI isn't changed by this (code keeps the rules above).
// A value needs 6+ characters with a digit or a symbol, and mustn't be a code expression (req.headers.authorization,
// process.env.X, a call). The commit scanner (scanSecrets) and redactSecrets don't use it: commits are code and docs,
// where such sentences appear as examples.
const PROSE_SECRET = /\b(?:passwords?|passwd|pwd|passcodes?|passphrases?|pins?|tokens?|keys?|api[ _-]?keys?|secrets?|access[ _-]?keys?|private[ _-]?keys?)\b(?:\s*[:=]\s*|\s+(?:is|was|of)\s+|\s+)["'`]?([^\s"'`]{6,})/gi;
const CODE_EXPRESSION = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$|[(){}[\]]/;

/** Attachment and code blocks blanked out with spaces (same length, so positions and line numbers stay right). */
function proseOnly(text) {
  return text.replace(/<<<[\s\S]*?>>>|```[\s\S]*?```/g, (block) => block.replace(/[^\n]/g, " "));
}

function locateProse(text) {
  const found = [];
  PROSE_SECRET.lastIndex = 0;
  for (const match of proseOnly(text).matchAll(PROSE_SECRET)) {
    const value = match[1].replace(/[.,;:!?)\]]+$/, "");
    if (value.length < 6 || !/[\d\W_]/.test(value)) continue;
    if (CODE_EXPRESSION.test(value) || isPlaceholderValue(value) || ENV_NAME_VALUE.test(value)) continue;
    const start = match.index + match[0].lastIndexOf(match[1]);
    found.push({ rule: "prose-secret", label: "secret written in words", start, end: start + value.length });
  }
  return found;
}

/** The values of secrets written as plain words (used by the general-question check in providers/policy.js). */
export function proseSecretValues(text) {
  const t = String(text ?? "");
  return locateProse(t).map((f) => t.slice(f.start, f.end));
}

/**
 * Every secret occurrence as { rule, label, line, start, end } (start/end of the SECRET part only).
 * Used internally; callers outside this file get findings without positions or values.
 * prose: also secrets written as plain words (AI requests and saved text only, M1 Step 4).
 */
function locate(text, { prose = false } = {}) {
  const found = [];
  for (const rule of SECRET_RULES) {
    rule.pattern.lastIndex = 0;
    for (const match of text.matchAll(rule.pattern)) {
      const value = rule.group ? match[rule.group] : match[0];
      if (!value || isPlaceholderValue(value)) continue;
      if (GENERIC_RULES.has(rule.id) && looksLikeName(value)) continue;
      const offset = rule.group ? match.index + match[0].lastIndexOf(value) : match.index;
      found.push({ rule: rule.id, label: rule.label, start: offset, end: offset + value.length });
    }
  }
  for (const value of known.keys()) {
    for (const match of text.matchAll(new RegExp(escapeRegex(value), "g"))) {
      found.push({ rule: "known-secret", label: "known secret from mentor/.env", start: match.index, end: match.index + value.length });
    }
  }
  // Last, so that when a plain-words match covers the same text as a known format (a Groq key after "my key is"),
  // the specific rule and its label win (the sort below is stable).
  if (prose) found.push(...locateProse(text));
  // Overlaps (e.g. a known value that is also a Groq key): keep the earliest, longest match.
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [];
  for (const f of found) {
    const last = merged.at(-1);
    if (last && f.start < last.end) { last.end = Math.max(last.end, f.end); continue; }
    merged.push({ ...f });
  }
  return merged;
}

/** Where secrets are: [{ rule, label, line }]. Never returns the secret itself. */
export function scanSecrets(text) {
  const t = String(text ?? "");
  const seen = new Set();
  const out = [];
  for (const f of locate(t)) {
    const line = lineAt(t, f.start);
    const key = `${f.rule}:${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ rule: f.rule, label: f.label, line });
  }
  return out;
}

function replaceAll(text, replacer, options) {
  const t = String(text ?? "");
  const spots = locate(t, options);
  if (!spots.length) return { text: t, count: 0, rules: [] };
  let out = "";
  let cursor = 0;
  for (const spot of spots) {
    out += t.slice(cursor, spot.start) + replacer(t.slice(spot.start, spot.end), spot);
    cursor = spot.end;
  }
  return { text: out + t.slice(cursor), count: spots.length, rules: [...new Set(spots.map((s) => s.rule))] };
}

/** One-way, for logs / errors / audit details: "[secret hidden: Groq API key]". */
export function redactSecrets(text) {
  return replaceAll(text, (_value, spot) => `[secret hidden: ${spot.label}]`);
}

/**
 * One-way placeholders for AI requests. Pass the same `state` (a new Map per request) to every message of one
 * request, so the same secret gets the same number. The Map holds values only while the request is being
 * built; callers must not keep it, log it or send it anywhere.
 */
export function placeholderSecrets(text, state = new Map(), options = undefined) {
  return replaceAll(text, (value, spot) => {
    if (!state.has(value)) state.set(value, `⟦REDACTED:${spot.rule}#${state.size + 1}⟧`);
    return state.get(value);
  }, options);
}

/** True when text contains a placeholder (an AI copied one into code). */
export function containsPlaceholder(text) {
  return /⟦REDACTED:[a-z0-9-]+#\d+⟧/.test(String(text ?? ""));
}

/** File names that are secrets by themselves (they belong in .gitignore, not in Git). */
export function isSecretFileName(filePath) {
  const name = String(filePath).split(/[\\/]/).pop().toLowerCase();
  if (name === ".env.example" || name.endsWith(".example")) return false;
  return /^\.env(\..+)?$/.test(name) || /\.(pem|key|pfx|p12|keystore|jks)$/.test(name) || /^id_(rsa|dsa|ecdsa|ed25519)$/.test(name) || /^(credentials|secrets?)\.(json|ya?ml|txt)$/.test(name);
}

/** Your home folder (C:\Users\you) becomes "~" in logs and diagnostics: it contains your username. */
export function redactHomePath(text, home = os.homedir()) {
  if (!home) return String(text ?? "");
  const variants = new Set([home, home.replace(/\\/g, "/"), home.replace(/\\/g, "\\\\")]);
  let out = String(text ?? "");
  for (const v of variants) out = out.replace(new RegExp(escapeRegex(v), "gi"), "~");
  return out;
}

// ---------- Saving to disk (M0 Step 2) ----------

/**
 * For anything written to disk (logs, errors.log): secrets hidden, home folder → "~".
 * homePath: false keeps paths exact (teaching.json stores real file paths to find your files again).
 */
export function scrubText(text, { homePath = true } = {}) {
  // M1 Step 4: secrets written as plain words too (a question title in the daily log, an activity entry...).
  const hidden = replaceAll(text, (_value, spot) => `[secret hidden: ${spot.label}]`, { prose: true }).text;
  return homePath ? redactHomePath(hidden) : hidden;
}

/** scrubText for every string inside an object or array (activity entries, saved state). */
export function scrubDeep(value, options) {
  if (typeof value === "string") return scrubText(value, options);
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, options));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubDeep(v, options)]));
  return value;
}

// ---------- AI requests (M0 Step 2) ----------

/** Added to the system prompt whenever a request contains placeholders. */
export const PLACEHOLDER_RULE = "Privacy rule: text like ⟦REDACTED:groq-key#1⟧ is a secret (an API key or a password) that was hidden before this request. You never see the real value. Never copy a placeholder into code as if it were a value. When code needs a secret, read it from an environment variable (for example process.env.GROQ_API_KEY) and list the name with a fake value in .env.example.";

/**
 * Every AI request (all providers) goes through this. Secrets in any message become one-way placeholders,
 * numbered consistently across the whole request. There is NO way back: nothing maps a placeholder to a value.
 * Returns { messages, hidden, mask }:
 *   hidden  how many different secrets were replaced
 *   mask    a one-way function hiding the same values in other text of the same job (its title and log entry),
 *           even where no pattern would find them. Use it, then drop it: never store it, emit it or log it.
 */
export function protectMessages(messages) {
  const state = new Map();
  const list = messages ?? [];
  // Pass 1: find every secret value in the WHOLE request (code, question, terminal output...), including secrets
  // written as plain words in its prose (M1 Step 4, decision B).
  const prose = { prose: true };
  for (const m of list) if (typeof m?.content === "string") placeholderSecrets(m.content, state, prose);
  // A value found in one place is hidden everywhere in the request, also where no pattern would catch it
  // (a password in your code, typed again in a plain sentence: found by the Step 2 flow test).
  // Only values of 6+ characters: a 1-letter URL password must not wipe out every "p" in the prompt.
  // Values from the GENERIC rules (password = "...", NAME=...) also need a digit or a symbol: a letters-only value
  // like "keyboard" could be an ordinary word, and hiding every "keyboard" would make the AI copy placeholders
  // into unrelated code (every proposal blocked). It's still hidden where the pattern found it.
  const ruleOf = (placeholder) => placeholder.match(/⟦REDACTED:([a-z0-9-]+)#/)?.[1];
  const everywhere = [...state]
    .filter(([value, placeholder]) => value.length >= 6 && (!GENERIC_RULES.has(ruleOf(placeholder)) || /[^A-Za-z]/.test(value)))
    .sort((a, b) => b[0].length - a[0].length);
  // Pass 2: replace. The numbering from pass 1 is reused, so one secret keeps one placeholder.
  const out = list.map((m) => {
    if (typeof m?.content !== "string") return m; // e.g. a local-only screenshot message: images can't be redacted
    let text = placeholderSecrets(m.content, state, prose).text;
    for (const [value, placeholder] of everywhere) text = text.split(value).join(placeholder);
    return text !== m.content ? { ...m, content: text } : m;
  });
  const hidden = state.size;
  state.clear();
  if (hidden || out.some((m) => containsPlaceholder(m?.content))) {
    const i = out.findIndex((m) => m?.role === "system" && typeof m.content === "string");
    if (i >= 0) out[i] = { ...out[i], content: `${out[i].content}\n- ${PLACEHOLDER_RULE}` };
    else out.unshift({ role: "system", content: PLACEHOLDER_RULE });
  }
  const mask = (text) => {
    let t = String(text ?? "");
    for (const [value, placeholder] of everywhere) t = t.split(value).join(placeholder);
    return t;
  };
  return { messages: out, hidden, mask };
}

// ---------- The way out of a blocked proposal: "Move it to .env" (M0 Step 2) ----------

const PLACEHOLDER = /⟦REDACTED:([a-z0-9-]+)#(\d+)⟧/g;
const JS_FILE = /\.(c|m)?[jt]sx?$/i;
const STRING_LITERAL = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;

// The usual environment variable name for each kind of secret.
const ENV_NAMES = {
  "private-key": "PRIVATE_KEY", "auth-header": "API_TOKEN", "bearer-token": "API_TOKEN",
  "anthropic-key": "ANTHROPIC_API_KEY", "openai-key": "OPENAI_API_KEY", "groq-key": "GROQ_API_KEY",
  "huggingface-token": "HF_TOKEN", "github-token": "GITHUB_TOKEN", "aws-access-key": "AWS_ACCESS_KEY_ID",
  "aws-secret-key": "AWS_SECRET_ACCESS_KEY", "google-api-key": "GOOGLE_API_KEY", "slack-token": "SLACK_TOKEN",
  "stripe-key": "STRIPE_SECRET_KEY", jwt: "JWT_TOKEN", "url-password": "DATABASE_PASSWORD",
};
// For these, the variable's own name says more (const dbPassword = ... → DB_PASSWORD).
const NAMED_BY_CODE = new Set(["secret-assignment", "env-secret", "known-secret"]);

/** "dbPassword" → "DB_PASSWORD", "api-key" → "API_KEY". */
export function toEnvName(identifier) {
  return String(identifier ?? "").replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();
}

function exampleValue(name) {
  if (/PASSWORD|PASSWD|PWD/.test(name)) return "your-password-here";
  if (/TOKEN/.test(name)) return "your-token-here";
  if (/KEY/.test(name)) return "your-key-here";
  return "your-secret-here";
}

function urlEnvName(url) {
  const scheme = String(url).match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1].toLowerCase() ?? "";
  if (/^(postgres(ql)?|mysql|mariadb|mongodb(\+srv)?|mssql|sqlserver)$/.test(scheme)) return "DATABASE_URL";
  if (/^https?$/.test(scheme) || !scheme) return "SERVICE_URL";
  return `${scheme.replace(/[^a-z0-9].*$/, "").toUpperCase()}_URL`;
}

/**
 * Rewrites proposed files so they read secrets from the environment instead of containing placeholders.
 * It never inserts a real secret (it doesn't know any): you type the real value into .env yourself.
 *   JS/TS:  "⟦…groq-key#1⟧"              → process.env.GROQ_API_KEY
 *           "postgres://u:⟦…⟧@host/db"    → process.env.DATABASE_URL   (.env.example gets the URL with YOUR-PASSWORD)
 *           "Bearer ⟦…⟧" or a `template`  → `Bearer ${process.env.API_TOKEN}`
 *   Other files (.env.example, .md, comments): the placeholder becomes an obvious example like your-key-here.
 * files: [{ path, after }] → { files: [{ path, after, changed }], vars: [{ name, example }] }
 */
export function moveSecretsToEnv(files) {
  const names = new Map(); // "placeholder|kind" -> env name (the same placeholder always gets the same name)
  const vars = new Map();  // env name -> example value for .env.example
  const nameFor = (key, base) => {
    if (names.has(key)) return names.get(key);
    const used = new Set(names.values());
    let name = base || "SECRET";
    for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
    names.set(key, name);
    return name;
  };
  const baseName = (rule, identifier) => (NAMED_BY_CODE.has(rule) && toEnvName(identifier)) || ENV_NAMES[rule] || "SECRET";

  const rewriteJsLine = (line) => line.replace(STRING_LITERAL, (whole, quote, body, offset) => {
    const found = [...body.matchAll(PLACEHOLDER)];
    if (!found.length) return whole;
    const identifier = line.slice(0, offset).match(/([A-Za-z_$][\w$]*)["']?\s*[:=]\s*$/)?.[1] ?? "";
    // 1. The string is only the secret → the whole string comes from the environment.
    if (found.length === 1 && found[0][0] === body) {
      const name = nameFor(found[0][0], baseName(found[0][1], identifier));
      vars.set(name, exampleValue(name));
      return `process.env.${name}`;
    }
    // 2. A connection URL with a hidden password → the whole URL comes from the environment.
    if (found.length === 1 && found[0][1] === "url-password" && quote !== "`") {
      const name = nameFor(`${found[0][0]}|url`, urlEnvName(body));
      vars.set(name, body.replace(found[0][0], "YOUR-PASSWORD"));
      return `process.env.${name}`;
    }
    // 3. Anything else: only the secret part comes from the environment, inside a template literal.
    const safeBody = quote === "`" ? body : body.replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
    const inner = safeBody.replace(PLACEHOLDER, (ph, rule) => {
      const name = nameFor(ph, baseName(rule, identifier));
      vars.set(name, exampleValue(name));
      return `\${process.env.${name}}`;
    });
    return `\`${inner}\``;
  });

  // Outside code strings: an obvious example value (never a real one).
  const exampleLine = (line) => line.replace(PLACEHOLDER, (ph, rule) => {
    if (rule === "url-password") return "YOUR-PASSWORD";
    const envName = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/)?.[1];
    return exampleValue(names.get(ph) ?? envName ?? baseName(rule, ""));
  });

  const out = (files ?? []).map((f) => {
    const before = String(f.after ?? "");
    if (!containsPlaceholder(before)) return { ...f, changed: false };
    const isJs = JS_FILE.test(String(f.path ?? ""));
    const after = before.split("\n").map((line) => exampleLine(isJs ? rewriteJsLine(line) : line)).join("\n");
    return { ...f, after, changed: after !== before };
  });
  return { files: out, vars: [...vars].map(([name, example]) => ({ name, example })) };
}
