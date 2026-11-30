// Checks your code with real tools BEFORE Kiritan talks about it.
// Principle: code verifies, AI explains. Facts come from here, and the AI only explains them.
//
// - JavaScript files get a syntax check (node --check). It only PARSES the code, so it runs outside the sandbox.
// - JavaScript files inside lessons/ are also RUN for a few seconds, so Kiritan sees the real error
//   (like "ReferenceError: print is not defined"). Project files are never run automatically,
//   because they might start servers or change data.
//
// M0 Step 5: everything that RUNS code goes through Kiritan's sandbox (sandbox.js): lesson files, Kiritan's own
// suggested code, and tests. Without a sandbox, or if its self-test failed, nothing is run (fail closed): there
// is no fallback to running code directly. Results are "reported by the sandboxed run", never "verified".

import { execFile } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { isSecretFileName } from "./privacy.js";

const JS_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const MAX_OUTPUT_CHARS = 2000;
export const SANDBOX_LABEL = "reported by the sandboxed run";
const NO_SANDBOX = "Kiritan's sandbox isn't available, so it wasn't run (Kiritan never runs code outside it)";

/**
 * The small files next to a file (same folder, not deeper), so require("./helper.js") and data files still work
 * inside the sandbox. Never secret files (.env, keys). Copied by content by the sandbox.
 */
function siblingFiles(folder, skip, sandbox) {
  let entries = [];
  try { entries = fsSync.readdirSync(folder, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((e) => e.isFile() && e.name !== skip && sandbox.extensions.includes(path.extname(e.name).toLowerCase()) && !isSecretFileName(e.name))
    .filter((e) => { try { return fsSync.statSync(path.join(folder, e.name)).size <= sandbox.maxFileBytes; } catch { return false; } })
    .slice(0, 50)
    .map((e) => ({ path: e.name, from: path.join(folder, e.name), sourceRoot: folder }));
}

/** Runs one lesson file (your saved file or your unsaved code) in the sandbox. */
async function runLessonFile(file, code, { sandbox, timeoutMs, signal }) {
  if (!sandbox) return { notRun: `Not run: ${NO_SANDBOX}.` };
  const folder = path.dirname(file);
  const name = path.basename(file);
  const r = await sandbox.run({ files: [...siblingFiles(folder, name, sandbox), { path: name, content: code }], args: [name], timeoutMs, signal });
  // Fail closed: "The sandbox is unavailable, so nothing was run: …", or a refused file ("Refused: …").
  if (!r.ran) return { notRun: r.failClosed ? r.reason : `Not run. ${r.reason}` };
  return {
    run: {
      ok: r.ok && !r.denials.length, exitCode: r.exitCode, output: r.output.slice(0, MAX_OUTPUT_CHARS), error: r.error,
      timedOut: r.timedOut, denials: r.denials, memoryExceeded: r.memoryExceeded, outputTooBig: r.outputTooBig, sandboxed: true,
    },
  };
}

/**
 * Checks one file. Returns:
 * { checked, unsaved, syntax: { ok, output, error } | null, run: { ok, exitCode, output, error, timedOut } | null, note }
 * content: the code as it is in your editor right now. If it differs from the saved file,
 * a temporary copy is checked instead, so Kiritan sees your UNSAVED changes. Your file is never touched.
 */
export async function verifyFile(file, { root, runLessonFiles = true, timeoutMs = 5000, nodePath = "node", signal, content = null, sandbox = null } = {}) {
  const ext = path.extname(file).toLowerCase();
  if (!JS_EXTENSIONS.has(ext)) {
    return { checked: false, unsaved: false, syntax: null, run: null, note: "No automatic checks for this file type yet." };
  }

  let folder = path.dirname(file);
  let name = path.basename(file);
  let tempDir = null;
  if (content != null) {
    let saved = null;
    try { saved = await fs.readFile(file, "utf8"); } catch { /* new, never-saved file */ }
    if (saved !== content) {
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "codehero-unsaved-"));
      await fs.writeFile(path.join(tempDir, name), content, "utf8");
      folder = tempDir;
    }
  }
  const unsaved = Boolean(tempDir);
  const unsavedNote = unsaved ? " (checked your unsaved changes)" : "";

  try {
    const syntax = await runProcess(nodePath, ["--check", name], { cwd: folder, timeoutMs, signal });
    if (!syntax.ok) {
      return { checked: true, unsaved, syntax, run: null, note: `The syntax check failed, so the file wasn't run${unsavedNote}.` };
    }
    if (runLessonFiles && root && isInside(file, path.join(root, "lessons"))) {
      const code = content ?? await fs.readFile(file, "utf8");
      const result = await runLessonFile(file, code, { sandbox, timeoutMs, signal });
      if (result.notRun) return { checked: true, unsaved, syntax, run: null, notRun: true, note: result.notRun };
      return { checked: true, unsaved, syntax, run: result.run, note: unsaved ? "Checked your unsaved changes." : "" };
    }
    return { checked: true, unsaved, syntax, run: null, note: `Not run automatically (only files in lessons/ are run)${unsavedNote}.` };
  } finally {
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
  }
}

/** True only when a check showed the code runs without errors (and the sandbox blocked nothing). */
export function provedWorking(evidence) {
  // M2 Step 3 (C3): a cached check never proves anything (a content hash doesn't prove the environment is unchanged).
  return Boolean(!evidence?.cached && evidence?.run?.ok && !evidence.run.denials?.length);
}

/** "14:02": when a cached check (M2 Step 3, D5) originally ran, in local time. */
export function checkedAtLabel(at) {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** A short summary for the window: { status, headline }. Runs say they were reported by the sandboxed run. */
export function summarizeEvidence(evidence) {
  if (!evidence) return null;
  // M2 Step 3 (C3): a cached result says so, and when it ran; it's never presented as a fresh check.
  if (evidence.cached) {
    const summary = summarizeEvidence({ ...evidence, cached: null });
    return { ...summary, cached: true, headline: `${summary.headline} · cached from ${checkedAtLabel(evidence.cached.at)} (content unchanged since)` };
  }
  if (!evidence.checked) return { status: "unchecked", headline: evidence.note };
  const tag = evidence.unsaved ? " · unsaved changes" : "";
  const ran = ` · ${SANDBOX_LABEL}`;
  if (!evidence.syntax.ok) return { status: "error", headline: `Syntax error: ${evidence.syntax.error || "see details"}${tag}` };
  if (!evidence.run) return evidence.notRun ? { status: "unchecked", headline: `Syntax OK · ${evidence.note}${tag}` } : { status: "syntax-ok", headline: `Syntax OK (not run)${tag}` };
  if (evidence.run.denials?.length) return { status: "blocked", headline: `Blocked by the sandbox: ${evidence.run.denials.join("; ")}${tag}` };
  if (evidence.run.memoryExceeded) return { status: "error", headline: `Stopped: it used too much memory${tag}${ran}` };
  if (evidence.run.outputTooBig) return { status: "error", headline: `Stopped: it printed more than 1 MB${tag}${ran}` };
  if (evidence.run.timedOut) return { status: "timeout", headline: `Still running after the time limit (infinite loop, or waiting for input?)${tag}${ran}` };
  if (!evidence.run.ok) return { status: "error", headline: `${evidence.run.error || `Crashed (exit code ${evidence.run.exitCode})`}${tag}${ran}` };
  return { status: "ok", headline: `Ran with no errors${tag}${ran}` };
}

/** The evidence as plain text, for the AI's prompt. */
export function describeEvidence(evidence, file) {
  if (!evidence) return "Not checked.";
  if (evidence.cached) {
    return `Cached check from ${checkedAtLabel(evidence.cached.at)}: this exact content was checked then and hasn't changed since. It was NOT run again now.\n${describeEvidence({ ...evidence, cached: null }, file)}`;
  }
  if (!evidence.checked) return evidence.note;
  const name = path.basename(file);
  const lines = [];
  lines.push(evidence.syntax.ok
    ? `Syntax check (node --check ${name}): passed.`
    : `Syntax check (node --check ${name}): FAILED.\n${evidence.syntax.output}`);
  if (evidence.run) {
    const where = evidence.run.sandboxed ? ` in Kiritan's sandbox (${SANDBOX_LABEL})` : "";
    if (evidence.run.denials?.length) lines.push(`The sandbox BLOCKED something while it ran: ${evidence.run.denials.join("; ")}.`);
    if (evidence.run.timedOut) {
      lines.push(`Ran it (node ${name})${where}: it was still running when the time limit stopped it. It may have an infinite loop or be waiting for input.`);
    } else {
      lines.push(`Ran it (node ${name})${where}: exit code ${evidence.run.exitCode}, ${evidence.run.ok ? "no errors" : "it crashed"}.`);
      lines.push(`Real output:\n${evidence.run.output || "(no output)"}`);
    }
  } else if (evidence.note) {
    lines.push(evidence.note);
  }
  return lines.join("\n");
}

/** All raw output text (used by the fact-checker as "things that really happened"). */
export function rawEvidenceText(evidence) {
  return [evidence?.syntax?.output, evidence?.run?.output].filter(Boolean).join("\n");
}

/** Syntax-checks a piece of code (like Kiritan's own suggested implementation) without running it. */
export async function syntaxCheckCode(code, { nodePath = "node", timeoutMs = 5000, signal, ext = ".js" } = {}) {
  const file = path.join(os.tmpdir(), `codehero-check-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
  await fs.writeFile(file, code, "utf8");
  try {
    return await runProcess(nodePath, ["--check", file], { cwd: os.tmpdir(), timeoutMs, signal });
  } finally {
    await fs.rm(file, { force: true });
  }
}

// Kiritan's own suggested code is only run automatically if it can't touch your computer:
// no modules, no files, no network, no processes, no eval, no endless loops.
const UNSAFE_CODE = /\brequire\s*\(|\bimport\b|\bprocess\.|\bchild_process\b|\bfs\b|\bnet\b|\bhttps?\b|\bfetch\s*\(|\beval\s*\(|\bFunction\s*\(|\bwhile\s*\(\s*true\s*\)|\bfor\s*\(\s*;\s*;\s*\)/;

/**
 * Runs a piece of code (like Kiritan's suggested implementation) in the SANDBOX with a time limit.
 * The "uses modules or system features" filter stays as an extra layer. Returns { ran: false, reason } when it
 * isn't run (filtered, no sandbox, or the sandbox is unavailable), otherwise the sandboxed run result.
 */
export async function runSnippet(code, { timeoutMs = 5000, signal, sandbox = null } = {}) {
  if (UNSAFE_CODE.test(code)) {
    return { ran: false, reason: "It uses modules or system features, so only its syntax was checked." };
  }
  if (!sandbox) return { ran: false, reason: NO_SANDBOX };
  const r = await sandbox.run({ files: [{ path: "suggested.js", content: code }], args: ["suggested.js"], timeoutMs, signal });
  if (!r.ran) return { ran: false, reason: r.failClosed ? "the sandbox is unavailable" : r.reason };
  return {
    ran: true, ok: r.ok && !r.denials.length, exitCode: r.exitCode, output: r.output.slice(0, MAX_OUTPUT_CHARS),
    error: r.error, timedOut: r.timedOut, denials: r.denials, sandboxed: true,
  };
}

/** True for files inside the lessons/ folder (the only files that are run automatically). */
export function isLessonFile(file, root) {
  return Boolean(root) && isInside(file, path.join(root, "lessons"));
}

function isInside(file, folder) {
  const rel = path.relative(folder, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function runProcess(command, args, { cwd, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true, signal },
      (err, stdout, stderr) => {
        if (err?.name === "AbortError") return reject(err);
        if (err?.code === "ENOENT") {
          return resolve({ ok: false, exitCode: null, output: `Couldn't start "${command}". Is Node.js installed?`, error: "Node.js not found", timedOut: false });
        }
        const timedOut = Boolean(err?.killed);
        const exitCode = err ? (typeof err.code === "number" ? err.code : null) : 0;
        // Shorter paths are easier to read and use fewer tokens.
        const tidy = (text) => String(text).split(`${cwd}${path.sep}`).join("");
        const output = tidy([stdout, stderr].filter((s) => s && s.trim()).join("\n")).slice(0, MAX_OUTPUT_CHARS).trim();
        resolve({ ok: !err, exitCode, output, error: firstErrorLine(tidy(stderr)), timedOut });
      },
    );
  });
}

// The most useful line of an error report, like "ReferenceError: print is not defined".
function firstErrorLine(stderr) {
  const lines = String(stderr).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => /\b[A-Z][A-Za-z]*(Error|Exception)\b/.test(l)) ?? lines[0] ?? "";
}

/**
 * Phase 4.5 (Code with me): runs proposed tests in the SANDBOX (a fresh copy, so your real files are never
 * touched). files: { "relative/path.js": "content" } (the folder's code plus Kiritan's proposed files).
 * Returns { ran, passed, failed, output, timedOut, denials, sandboxed }. Tests the AI wrote are only REPORTED by
 * the sandboxed run: code in the same process could print anything, so they never prove the code works.
 */
export async function runNodeTests(files, testFile, { timeoutMs = 10000, signal, sandbox = null } = {}) {
  if (!sandbox) return { ran: false, passed: 0, failed: 0, output: `${NO_SANDBOX}.`, timedOut: false, notRun: true };
  const list = Object.entries(files).map(([rel, content]) => ({ path: rel, content }));
  const r = await sandbox.runTestFile({ files: list, testFile, reporter: "tap", timeoutMs, signal });
  if (!r.ran) return { ran: false, passed: 0, failed: 0, output: r.reason, timedOut: false, notRun: true };
  const count = (name) => {
    const line = r.stdout.split(/\r?\n/).find((l) => l.startsWith(`# ${name} `));
    return line ? Number(line.slice(name.length + 3)) || 0 : 0;
  };
  return {
    ran: true, passed: count("pass"), failed: count("fail") + count("cancelled"), output: r.output.slice(0, MAX_OUTPUT_CHARS),
    timedOut: r.timedOut, denials: r.denials, sandboxed: true,
  };
}
