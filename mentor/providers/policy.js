// What a request carries, and so who may receive it (M1 Step 3: the learner's decisions 1–4 and Step 3 rules).
//
// Data classes:
//   screen        screen text, screenshots, images                       → this laptop only (fixed in code)
//   private-code  every task about your code or project, every task kind  → this laptop only
//                 Kiritan doesn't know (decision 2), and any general
//                 question that fails a check below
//   general       a question YOU marked "general, no code", for THIS       → this laptop, or a provider whose policy is
//                 question only, sent with nothing attached, that passes     "no-training" (decision 1). A "may-train"
//                 every content check                                       provider only if the config allows it
//                                                                            (decision 3); "unknown" never.
// Anything that can't be checked counts as private-code (fail closed).
//
// What the content checks can't do: recognize confidential prose (a business idea, a client's name). Only you can
// decide that a question is general. They catch code, file paths and links, terminal output and error traces, secrets
// (M0's patterns, plus the exact values in mentor/.env), email addresses, Kiritan's own attachment blocks, unexpected
// request shapes, and requests too long to check safely.

import { scanSecrets } from "../privacy.js";
import { looksLikeCode } from "../analysis.js";

/** Screen text and screenshots never leave the laptop. Fixed in code, not a setting. */
export const LOCAL_ONLY_KINDS = new Set(["screenshot", "watch"]);

/** The only task kind that can ever be "general": a question the learner explicitly marked "general, no code". */
export const GENERAL_KIND = "general";

/** Every task kind in the code at M1 Step 0 (24). All of them are private-code (only labels differ in the audit). */
export const KNOWN_TASK_KINDS = new Set([
  "code", "pair", "plan", "debug", "teach", "git", "tests", "review", "hint", "gitignore", "fix", "build",
  "write", "watch", "terminal", "step", "screenshot", "quiz", "question", "problem", "guided", "explain",
  "exercise", "debug-read",
]);

/** Provider privacy classes, strongest first. A provider with no declared class is "unknown". */
export const PROVIDER_PRIVACY = ["local", "no-training", "may-train", "unknown"];

/** A request carries an image when a message has an images list or its content is given as parts. */
export function hasImages(messages = []) {
  return messages.some((m) => m.images?.length || Array.isArray(m.content));
}

/** May a provider with this privacy class receive this data class? */
export function mayReceive(dataClass, providerPrivacy, { allowMayTrain = false } = {}) {
  if (providerPrivacy === "local") return true;
  if (dataClass !== "general") return false;
  if (providerPrivacy === "no-training") return true;
  if (providerPrivacy === "may-train") return allowMayTrain === true;
  return false; // "unknown", or anything misspelled
}

// ---------- The content checks for a general question ----------

export const LIMITS = { userChars: 2000, userLines: 30 }; // the whole user message (the question is ~1,700 chars max)

// Not anchored to the start of a line: the question sits inside the template line "My question (...): <question>".
const TERMINAL = [
  /\bat\s+\S+.*:\d+:\d+\)?/,                             // a stack frame: "at main (C:\x\app.js:3:5)"
  /(?:^|\s)PS\s+[A-Za-z]:\\|\b[A-Za-z]:\\[^>\n]*>|^\s*\$\s/m, // a prompt: "PS C:\...>", "C:\...>", "$ " (own line)
  /\bnpm (?:ERR!|error\b)/i,                              // (no \b after "!": it never matched there)
  /Traceback \(most recent call last\)/,
  /\bnode:internal\//,
  /\b[\w.-]+\.(?:m?js|cjs|jsx?|tsx?|py|java|cs|go|rb|php|sql|json|html|css):\d+(?::\d+)?\b/i, // file:line
];
const PATHS = [
  /\b[A-Za-z]:[\\/]/,                                    // C:\  or  C:/
  /\\\\[\w.$-]+\\/,                                      // \\server\share
  /(?:^|[\s"'(`])(?:\.{1,2}|~)[\\/]\S/m,                 // ./x  ../x  ~/x
  /\b[\w.-]+(?:[\\/][\w.-]+)+\.[A-Za-z0-9]{1,8}\b/,      // src/app.js, projects\shop\server.js
  /\bhttps?:\/\/\S+/i,                                   // any link
  /\b(?:localhost|127\.0\.0\.1):\d+/i,                   // a local server address
];
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;

// A secret written as plain words ("my password is Bear2027z", "api key abc123xyz"). M0's patterns need code-like
// syntax (password = "..."), so a question typed in prose wasn't caught (found in M1 Step 3). A secret word followed
// by a value-like word (6+ characters with a digit or symbol) counts; "how do I store a password safely?" has no such
// value, so it stays a question.
const PROSE_SECRET = /\b(?:passwords?|passwd|pwd|passcodes?|passphrases?|pins?|tokens?|keys?|api[ _-]?keys?|secrets?|access[ _-]?keys?|private[ _-]?keys?)\b(?:\s*[:=]\s*|\s+(?:is|was|of)\s+|\s+)["'`]?([^\s"'`]{6,})/gi;

/** The values of secrets written as plain words in a text (see PROSE_SECRET). */
export function proseSecrets(text) {
  const values = [];
  for (const match of String(text ?? "").matchAll(PROSE_SECRET)) {
    const value = match[1].replace(/[.,;!?)\]]+$/, "");
    if (value.length >= 6 && /[\d\W_]/.test(value)) values.push(value);
  }
  return values;
}

// Code signals. ONE signal is still a question ("what's the difference between == and ===?", "what does map() do?",
// "what is the <div> tag?"). Code is: two different signals on one line ("let x = 5", "arr.map(x => x * 2)"),
// a line shaped like code (ending in { or ;, or starting with }), or two lines that each have a signal (a pasted
// multi-line snippet, even Python). When unsure, a question stays on the laptop.
const SIGNALS = [
  /\b(?:const|let|var|function|return|import|export|require|class|def|async|await|public|private|static|void|elif)\b/,
  /\b[A-Za-z_$][\w$]*\s*=\s*[^=\s]/,                     // an assignment
  /\b[A-Za-z_$][\w$.]*\([^)\n]*\)/,                      // a call
  /;/,
  /[{}]/,
  /=>|===|!==|&&|\|\|/,
  /<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?>/,                    // an HTML tag
  /\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^\n]*\b(?:FROM|INTO|SET|WHERE)\b/, // an SQL statement
];
const signalsIn = (line) => SIGNALS.filter((re) => re.test(line)).length;
const shapedLikeCode = (line) => /[{;]\s*$/.test(line) || /^\s*}/.test(line);

function codeIn(text) {
  const lines = text.split(/\r?\n/);
  if (lines.some((l) => signalsIn(l) >= 2 || shapedLikeCode(l))) return true;
  return lines.filter((l) => signalsIn(l) >= 1).length >= 2;
}

/** The first reason a text can't go to the cloud as a general question, or null. */
export function contentProblem(text) {
  const t = String(text ?? "");
  if (/<<<|>>>/.test(t)) return "attachment";              // Kiritan's own attachment blocks (file, selection, facts)
  if (scanSecrets(t).length || proseSecrets(t).length) return "secret";
  if (TERMINAL.some((re) => re.test(t))) return "terminal-output";
  if (PATHS.some((re) => re.test(t))) return "file-path";
  if (EMAIL.test(t)) return "personal-data";
  if (/```|~~~/.test(t)) return "looks-like-code";     // a code block
  if (looksLikeCode(t) || codeIn(t)) return "looks-like-code";
  return null;
}

/**
 * The first reason a request can't go out as a general question, or null. The request must be exactly
 * Kiritan's rules (system) + one plain-text user message, with nothing attached, and every part must pass contentProblem.
 */
export function generalQuestionProblems(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return "unexpected-shape";
  let users = 0;
  for (const m of messages) {
    if (!m || typeof m !== "object" || Array.isArray(m)) return "unexpected-shape";
    if (Object.keys(m).some((k) => k !== "role" && k !== "content")) return "attachment"; // images, files, anything extra
    if (m.role !== "system" && m.role !== "user") return "unexpected-shape";
    if (typeof m.content !== "string") return "unexpected-shape";
    if (m.role === "user") {
      users++;
      if (m.content.length > LIMITS.userChars || m.content.split(/\r?\n/).length > LIMITS.userLines) return "too-long";
    }
  }
  if (users !== 1) return "unexpected-shape";
  for (const m of messages) {
    const problem = contentProblem(m.content);
    if (problem) return problem;
  }
  return null;
}

/**
 * What this request carries. Returns { dataClass, why }:
 *   why = "screen-text" | "images" | "code-task" | "unknown-kind" | "no-opt-in" | "opted-in" | a contentProblem /
 *         generalQuestionProblems reason | "could-not-check"
 */
export function classifyRequest({ kind, messages = [], optIn = false } = {}) {
  try {
    if (LOCAL_ONLY_KINDS.has(kind)) return { dataClass: "screen", why: "screen-text" };
    if (hasImages(messages)) return { dataClass: "screen", why: "images" };
    if (kind !== GENERAL_KIND) return { dataClass: "private-code", why: KNOWN_TASK_KINDS.has(kind) ? "code-task" : "unknown-kind" };
    if (optIn !== true) return { dataClass: "private-code", why: "no-opt-in" };
    const problem = generalQuestionProblems(messages);
    return problem ? { dataClass: "private-code", why: problem } : { dataClass: "general", why: "opted-in" };
  } catch {
    return { dataClass: "private-code", why: "could-not-check" }; // fail closed
  }
}
