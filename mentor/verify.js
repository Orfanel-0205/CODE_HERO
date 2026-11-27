// Checks your code with real tools BEFORE Kiritan talks about it.
// Principle: code verifies, AI explains. Facts come from here, and the AI only explains them.
//
// - JavaScript files get a syntax check (node --check).
// - JavaScript files inside lessons/ are also RUN for a few seconds, so Kiritan sees the real error
//   (like "ReferenceError: print is not defined"). Project files are never run automatically,
//   because they might start servers or change data.

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const JS_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const MAX_OUTPUT_CHARS = 2000;

/**
 * Checks one file. Returns:
 * { checked, unsaved, syntax: { ok, output, error } | null, run: { ok, exitCode, output, error, timedOut } | null, note }
 * content: the code as it is in your editor right now. If it differs from the saved file,
 * a temporary copy is checked instead, so Kiritan sees your UNSAVED changes. Your file is never touched.
 */
export async function verifyFile(file, { root, runLessonFiles = true, timeoutMs = 5000, nodePath = "node", signal, content = null } = {}) {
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
      const run = await runProcess(nodePath, [name], { cwd: folder, timeoutMs, signal });
      return { checked: true, unsaved, syntax, run, note: unsaved ? "Checked your unsaved changes." : "" };
    }
    return { checked: true, unsaved, syntax, run: null, note: `Not run automatically (only files in lessons/ are run)${unsavedNote}.` };
  } finally {
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
  }
}

/** True only when a check proved the code runs without errors. */
export function provedWorking(evidence) {
  return Boolean(evidence?.run?.ok);
}

/** A short summary for the window: { status, headline }. */
export function summarizeEvidence(evidence) {
  if (!evidence) return null;
  if (!evidence.checked) return { status: "unchecked", headline: evidence.note };
  const tag = evidence.unsaved ? " · unsaved changes" : "";
  if (!evidence.syntax.ok) return { status: "error", headline: `Syntax error: ${evidence.syntax.error || "see details"}${tag}` };
  if (!evidence.run) return { status: "syntax-ok", headline: `Syntax OK (not run)${tag}` };
  if (evidence.run.timedOut) return { status: "timeout", headline: `Still running after the time limit (infinite loop, or waiting for input?)${tag}` };
  if (!evidence.run.ok) return { status: "error", headline: `${evidence.run.error || `Crashed (exit code ${evidence.run.exitCode})`}${tag}` };
  return { status: "ok", headline: `Ran with no errors${tag}` };
}

/** The evidence as plain text, for the AI's prompt. */
export function describeEvidence(evidence, file) {
  if (!evidence) return "Not checked.";
  if (!evidence.checked) return evidence.note;
  const name = path.basename(file);
  const lines = [];
  lines.push(evidence.syntax.ok
    ? `Syntax check (node --check ${name}): passed.`
    : `Syntax check (node --check ${name}): FAILED.\n${evidence.syntax.output}`);
  if (evidence.run) {
    if (evidence.run.timedOut) {
      lines.push(`Ran it (node ${name}): it was still running when the time limit stopped it. It may have an infinite loop or be waiting for input.`);
    } else {
      lines.push(`Ran it (node ${name}): exit code ${evidence.run.exitCode}, ${evidence.run.ok ? "no errors" : "it crashed"}.`);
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
 * Runs a piece of code (like Kiritan's suggested implementation) in a temporary folder with a time limit.
 * Returns { ran: false, reason } when the code isn't safe to run automatically, otherwise the run result.
 */
export async function runSnippet(code, { nodePath = "node", timeoutMs = 5000, signal } = {}) {
  if (UNSAFE_CODE.test(code)) {
    return { ran: false, reason: "It uses modules or system features, so only its syntax was checked." };
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codehero-run-"));
  const file = path.join(dir, "suggested.js");
  await fs.writeFile(file, code, "utf8");
  try {
    return { ran: true, ...(await runProcess(nodePath, ["suggested.js"], { cwd: dir, timeoutMs, signal })) };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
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
 * Phase 4.5 (Code with me): runs proposed tests in a TEMPORARY COPY of the folder, with a time limit,
 * so your real files are never touched. files: { "relative/path.js": "content" } (the folder's code
 * plus Kiritan's proposed files). Returns { ran, passed, failed, output, timedOut }.
 */
export async function runNodeTests(files, testFile, { nodePath = "node", timeoutMs = 10000, signal } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codehero-tests-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const target = path.join(dir, rel);
      if (!isInside(target, dir)) continue; // never write outside the temporary folder
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content, "utf8");
    }
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT; // otherwise the tests think they're nested in another test run
    const result = await new Promise((resolve, reject) => {
      execFile(nodePath, ["--test", "--test-reporter=tap", testFile], { cwd: dir, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true, signal, env },
        (err, stdout, stderr) => {
          if (err?.name === "AbortError") return reject(err);
          resolve({ stdout: String(stdout), stderr: String(stderr), timedOut: Boolean(err?.killed) });
        });
    });
    const count = (name) => {
      const line = result.stdout.split(/\r?\n/).find((l) => l.startsWith(`# ${name} `));
      return line ? Number(line.slice(name.length + 3)) || 0 : 0;
    };
    const output = [result.stdout, result.stderr].join("\n").split(`${dir}${path.sep}`).join("").slice(0, MAX_OUTPUT_CHARS).trim();
    return { ran: true, passed: count("pass"), failed: count("fail") + count("cancelled"), output, timedOut: result.timedOut };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
