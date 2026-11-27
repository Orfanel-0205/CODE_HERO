// Privacy (M0): finding and hiding secrets. One place, used by everything that sends or saves text.
//
//   scanSecrets(text)        where secrets are: [{ rule, label, line }]. NEVER the value itself.
//   redactSecrets(text)      one-way: "[secret hidden: Groq API key]". For logs, errors and audit details.
//   placeholderSecrets(...)  one-way placeholders for AI requests: ⟦REDACTED:groq-key#1⟧. The same secret gets
//                            the same number inside ONE request, so the AI can still reason about it.
//                            No lookup table is kept: a placeholder can never be turned back into the secret.
//   containsPlaceholder()    true when AI output copied a placeholder (such proposals are blocked, M0 Step 2).
//
// LIMITS (pattern matching can reduce risk, never remove it):
//   - Misses: unknown key formats, a plain password in an ordinary variable, secrets split across strings or
//     encoded (base64), text inside images, and personal data like names (a different problem).
//   - Over-matches sometimes: a harmless string may be hidden. That's the safe direction.
//   - Known exact values (registerKnownSecrets) are always caught, whatever their format.
//   The real defense is keeping secrets in .env, never in code. This is the safety net.

import os from "node:os";

// Values that are clearly examples, not secrets (used in docs and .env.example).
// "${...}" anywhere means code INTERPOLATION (like postgres://u:${process.env.DB_PASS}@h), which is the
// right way to do it, not a literal secret (found by the first-commit dry run, 2026-11-28).
const PLACEHOLDER_VALUE = /your[-_]?(key|password|token|secret)|YOUR-PASSWORD|pick-a-password|your-new-password|placeholder|example|changeme-placeholder|xxxx|\*{3,}|\.\.\.|…|^<.*>$|\$\{|^process\.env/i;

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

const known = new Set(); // exact secret values from mentor/.env, always hidden

/** Registers exact secret values (like the ones in mentor/.env). Short values are ignored (too many false hits). */
export function registerKnownSecrets(values) {
  for (const value of values) {
    const v = String(value ?? "").trim();
    if (v.length >= 6 && !PLACEHOLDER_VALUE.test(v)) known.add(v);
  }
}

/** For tests only. */
export function clearKnownSecrets() {
  known.clear();
}

export function isPlaceholderValue(value) {
  return PLACEHOLDER_VALUE.test(String(value ?? ""));
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const lineAt = (text, index) => text.slice(0, index).split("\n").length;

/**
 * Every secret occurrence as { rule, label, line, start, end } (start/end of the SECRET part only).
 * Used internally; callers outside this file get findings without positions or values.
 */
function locate(text) {
  const found = [];
  for (const rule of SECRET_RULES) {
    rule.pattern.lastIndex = 0;
    for (const match of text.matchAll(rule.pattern)) {
      const value = rule.group ? match[rule.group] : match[0];
      if (!value || isPlaceholderValue(value)) continue;
      const offset = rule.group ? match.index + match[0].lastIndexOf(value) : match.index;
      found.push({ rule: rule.id, label: rule.label, start: offset, end: offset + value.length });
    }
  }
  for (const value of known) {
    for (const match of text.matchAll(new RegExp(escapeRegex(value), "g"))) {
      found.push({ rule: "known-secret", label: "known secret from mentor/.env", start: match.index, end: match.index + value.length });
    }
  }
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

function replaceAll(text, replacer) {
  const t = String(text ?? "");
  const spots = locate(t);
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
export function placeholderSecrets(text, state = new Map()) {
  return replaceAll(text, (value, spot) => {
    if (!state.has(value)) state.set(value, `⟦REDACTED:${spot.rule}#${state.size + 1}⟧`);
    return state.get(value);
  });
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
