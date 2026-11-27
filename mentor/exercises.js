// Exercises with tests: the strongest kind of evidence Kiritan has.
// A lesson folder becomes an exercise when it has an exercise.json:
//   { id, title, file, tests, concepts, steps: [{ id, title, hints: [4 levels], solution, solutionExplain }] }
// Test names start with a step id in brackets, like "[task1] prints Hello", so results map to steps.

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPORTER = pathToFileURL(path.join(import.meta.dirname, "exercise-reporter.mjs")).href;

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
 * Runs the exercise's tests against your file (or your unsaved code, in a temporary copy).
 * Returns { ran, total, passed, failed, tests: [{ name, step, ok, message }], steps: [{ id, title, ok }], firstFailingStep, error }
 */
export async function runExerciseTests(exercise, { content = null, timeoutMs = 15000, nodePath = "node", signal } = {}) {
  let target = exercise.file;
  let tempDir = null;
  if (content != null) {
    let saved = null;
    try { saved = fs.readFileSync(exercise.file, "utf8"); } catch { /* not saved yet */ }
    if (saved !== content) {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "codehero-exercise-"));
      target = path.join(tempDir, path.basename(exercise.file));
      fs.writeFileSync(target, content, "utf8");
    }
  }

  // A clean environment: NODE_TEST_CONTEXT would make the tests think they're nested inside
  // another test run and skip everything (found when Kiritan's own tests ran the exercises).
  const env = { ...process.env, KIRITAN_EXERCISE_FILE: target, NODE_OPTIONS: "" };
  delete env.NODE_TEST_CONTEXT;

  try {
    const { stdout, stderr, timedOut } = await new Promise((resolve, reject) => {
      execFile(
        nodePath,
        ["--test", `--test-reporter=${REPORTER}`, "--test-timeout=5000", exercise.testFile],
        { cwd: exercise.dir, env, timeout: timeoutMs, windowsHide: true, signal, maxBuffer: 1024 * 1024 },
        (err, out, errOut) => {
          if (err?.name === "AbortError") return reject(err);
          resolve({ stdout: String(out), stderr: String(errOut), timedOut: Boolean(err?.killed) });
        },
      );
    });

    const tests = stdout.split(/\r?\n/).filter((line) => line.startsWith("{")).map((line) => {
      const t = JSON.parse(line);
      return { name: t.name, step: t.name.match(/^\[([\w-]+)\]/)?.[1] ?? null, ok: t.ok, message: t.message };
    });
    const steps = exercise.meta.steps.map((s) => {
      const mine = tests.filter((t) => t.step === s.id);
      return { id: s.id, title: s.title, ok: mine.length > 0 && mine.every((t) => t.ok), tests: mine.length };
    });
    const passed = tests.filter((t) => t.ok).length;
    let error = null;
    if (timedOut) error = "The tests took too long and were stopped (an infinite loop?).";
    else if (!tests.length) error = (stderr.trim().split("\n").slice(-4).join("\n") || "The tests didn't run.").slice(0, 400);
    return {
      ran: tests.length > 0,
      total: tests.length,
      passed,
      failed: tests.length - passed,
      tests,
      steps,
      firstFailingStep: steps.find((s) => !s.ok)?.id ?? null,
      unsaved: Boolean(tempDir),
      error,
    };
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/** True only when every test passed: the one case where "it works" is proven. */
export function testsProveIt(result) {
  return Boolean(result?.ran && result.total > 0 && result.failed === 0);
}

/** The results as plain text, for the AI's prompt (real facts). */
export function describeTests(result, exercise) {
  if (!result) return "";
  if (!result.ran) return `Exercise tests could not run: ${result.error}`;
  const lines = [`Exercise tests for "${exercise.meta.title}" (real, from running node --test): ${result.passed}/${result.total} passing.`];
  for (const t of result.tests) lines.push(`${t.ok ? "✓" : "✗"} ${t.name}${t.ok ? "" : `: ${t.message}`}`);
  return lines.join("\n");
}
