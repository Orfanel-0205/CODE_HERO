// Exercises with tests: the strongest kind of evidence Kiritan has.
// A lesson folder becomes an exercise when it has an exercise.json:
//   { id, title, file, tests, concepts, steps: [{ id, title, hints: [4 levels], solution, solutionExplain }] }
// Test names start with a step id in brackets, like "[task1] prints Hello", so results map to steps.

// M0 Step 5: the tests run in Kiritan's sandbox (one sandbox process per test file), never directly. Without a
// sandbox, or if its self-test failed, they don't run at all (fail closed). Results are "reported by the
// sandboxed run". These tests are hand-written (lessons/), which is why passing them may count as proof.

import fs from "node:fs";
import path from "node:path";

import { isSecretFileName } from "./privacy.js";

const SKIP_FOLDERS = new Set(["node_modules", ".git"]);

/** The lessons/ folder: the ancestor that holds the test kit (_kit/kit.js). The tests load it by a relative path. */
function findLessonsRoot(dir) {
  let current = path.resolve(dir);
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(current, "_kit", "kit.js"))) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/** The small files of a folder (and its subfolders, two levels), as sandbox copy entries relative to `base`. */
function folderEntries(folder, base, sandbox, depth = 2) {
  const out = [];
  const walk = (dir, level) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && level < depth && !SKIP_FOLDERS.has(e.name)) walk(full, level + 1);
      else if (e.isFile() && sandbox.extensions.includes(path.extname(e.name).toLowerCase()) && !isSecretFileName(e.name)) {
        out.push({ path: path.relative(base, full).split(path.sep).join("/"), from: full, sourceRoot: base });
      }
    }
  };
  walk(folder, 0);
  return out.slice(0, 200);
}

function notRun(exercise, reason) {
  const steps = exercise.meta.steps.map((s) => ({ id: s.id, title: s.title, ok: false, tests: 0 }));
  return { ran: false, notRun: true, total: 0, passed: 0, failed: 0, tests: [], steps, firstFailingStep: null, unsaved: false, error: reason };
}

/** The exercise for this file (an exercise.json next to it naming this file), or null. */
export function findExercise(file) {
  if (!file) return null;
  const dir = path.dirname(file);
  const metaPath = path.join(dir, "exercise.json");
  if (!fs.existsSync(metaPath)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (meta.file !== path.basename(file)) return null;
    return { dir, meta, file: path.join(dir, meta.file), testFile: path.join(dir, meta.tests) };
  } catch {
    return null;
  }
}

export function findStep(exercise, stepId) {
  return exercise?.meta.steps.find((s) => s.id === stepId) ?? null;
}

/**
 * Runs the exercise's tests against your file (or your unsaved code) in the SANDBOX: the kit and the exercise
 * folder are copied (by content) with their layout, and your unsaved code replaces the saved file in the copy.
 * Returns { ran, total, passed, failed, tests: [{ name, step, ok, message }], steps: [{ id, title, ok }],
 * firstFailingStep, error, denials, sandboxed }, or a "not run" result (notRun: true) without a working sandbox.
 */
export async function runExerciseTests(exercise, { content = null, timeoutMs = 15000, signal, sandbox = null } = {}) {
  if (!sandbox) return notRun(exercise, "Kiritan's sandbox isn't available, so the tests weren't run (Kiritan never runs code outside it).");
  const lessonsRoot = findLessonsRoot(exercise.dir);
  if (!lessonsRoot) return notRun(exercise, "The lesson kit (lessons/_kit/kit.js) wasn't found, so the tests couldn't run.");
  const rel = (p) => path.relative(lessonsRoot, p).split(path.sep).join("/");

  let unsaved = false;
  if (content != null) {
    let saved = null;
    try { saved = fs.readFileSync(exercise.file, "utf8"); } catch { /* not saved yet */ }
    unsaved = saved !== content;
  }
  const files = [
    ...folderEntries(path.join(lessonsRoot, "_kit"), lessonsRoot, sandbox, 0),
    ...folderEntries(exercise.dir, lessonsRoot, sandbox).filter((f) => content == null || path.resolve(f.from) !== path.resolve(exercise.file)),
  ];
  if (content != null) files.push({ path: rel(exercise.file), content });

  const r = await sandbox.runTestFile({ files, cwd: rel(exercise.dir), testFile: path.relative(exercise.dir, exercise.testFile).split(path.sep).join("/"), reporter: "kiritan", timeoutMs, testTimeoutMs: 5000, signal });
  if (!r.ran) return notRun(exercise, r.reason);

  const tests = r.stdout.split(/\r?\n/).filter((line) => line.startsWith("{")).map((line) => {
    const t = JSON.parse(line);
    return { name: t.name, step: t.name.match(/^\[([\w-]+)\]/)?.[1] ?? null, ok: t.ok, message: t.message };
  });
  const steps = exercise.meta.steps.map((s) => {
    const mine = tests.filter((t) => t.step === s.id);
    return { id: s.id, title: s.title, ok: mine.length > 0 && mine.every((t) => t.ok), tests: mine.length };
  });
  const passed = tests.filter((t) => t.ok).length;
  let error = null;
  if (r.denials.length) error = `The sandbox blocked something: ${r.denials.join("; ")}.`;
  else if (r.timedOut) error = "The tests took too long and were stopped (an infinite loop?).";
  else if (!tests.length) error = (r.stderr.trim().split("\n").slice(-4).join("\n") || "The tests didn't run.").slice(0, 400);
  return {
    ran: tests.length > 0,
    total: tests.length,
    passed,
    failed: tests.length - passed,
    tests,
    steps,
    firstFailingStep: steps.find((s) => !s.ok)?.id ?? null,
    unsaved,
    error,
    denials: r.denials,
    sandboxed: true,
  };
}

/**
 * True only when every hand-written lesson test passed (and the sandbox blocked nothing): the one case where
 * "it works" may be said. Still REPORTED by the sandboxed run, so it isn't called "verified" (adjustment A).
 */
export function testsProveIt(result) {
  return Boolean(result?.ran && result.total > 0 && result.failed === 0 && !result.denials?.length);
}

/** The results as plain text, for the AI's prompt (real facts). */
export function describeTests(result, exercise) {
  if (!result) return "";
  if (!result.ran) return `Exercise tests could not run: ${result.error}`;
  const lines = [`Exercise tests for "${exercise.meta.title}" (real, from running node --test${result.sandboxed ? " in Kiritan's sandbox; reported by the sandboxed run" : ""}): ${result.passed}/${result.total} passing.`];
  for (const t of result.tests) lines.push(`${t.ok ? "✓" : "✗"} ${t.name}${t.ok ? "" : `: ${t.message}`}`);
  return lines.join("\n");
}
