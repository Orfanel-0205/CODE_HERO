// The exercises themselves are tested: reference solutions must pass, and typical mistakes must fail clearly.
// The hand-written hints are checked against the hint-ladder rules too.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import os from "node:os";

import { findExercise, findStep, runExerciseTests, testsProveIt, describeTests } from "../exercises.js";
import { looksLikeCode } from "../analysis.js";
import { getConcept } from "../curriculum.js";
import { Sandbox } from "../sandbox.js";
import { HELLO_WITH_PRINT } from "./helpers/incident.js";

// M0 Step 5: the exercise tests run in the sandbox (the real lesson files are only READ, by content).
const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-exercises-"));
const sandbox = new Sandbox({ root: sandboxRoot });
test.after(() => fs.rmSync(sandboxRoot, { recursive: true, force: true }));

const LESSONS = path.resolve(import.meta.dirname, "..", "..", "lessons", "phase-1-javascript");
const SOLUTIONS = path.join(import.meta.dirname, "fixtures", "solutions");
const hello = findExercise(path.join(LESSONS, "01-hello", "hello.js"));
const scores = findExercise(path.join(LESSONS, "02-scores", "scores.js"));
const solution = (name) => fs.readFileSync(path.join(SOLUTIONS, name), "utf8");

test("exercise.json is found next to the lesson file, and only for that file", () => {
  assert.equal(hello.meta.id, "phase-1/01-hello");
  assert.equal(scores.meta.id, "phase-1/02-scores");
  assert.equal(findExercise(path.join(LESSONS, "01-hello", "other.js")), null);
  assert.equal(findExercise(path.join(LESSONS, "jsconfig.json")), null);
  assert.equal(findStep(scores, "task3").title, "highest(scores): the biggest score, with a loop");
});

test("the reference solutions pass every test (so the tests themselves are right)", async () => {
  for (const [exercise, file] of [[hello, "hello.js"], [scores, "scores.js"]]) {
    const result = await runExerciseTests(exercise, { content: solution(file), sandbox });
    assert.equal(result.error, null, result.error);
    assert.equal(result.failed, 0, describeTests(result, exercise));
    assert.ok(result.total >= 6);
    assert.equal(testsProveIt(result), true);
    assert.ok(result.steps.every((s) => s.ok && s.tests > 0), "every step has tests, and they pass");
  }
});

test("regression: the real print() file fails with a clear message, and greet still gets credit", async () => {
  const result = await runExerciseTests(hello, { content: HELLO_WITH_PRINT, sandbox });
  const byStep = Object.fromEntries(result.steps.map((s) => [s.id, s.ok]));
  assert.equal(byStep.run, false);
  assert.match(result.tests.find((t) => t.step === "run").message, /Your file crashed: ReferenceError: print is not defined \(line 6\)/);
  assert.equal(result.tests.find((t) => t.name.startsWith("[task3] greet(name) RETURNS")).ok, true, "greet itself is correct");
  assert.equal(result.firstFailingStep, "run");
  assert.equal(result.unsaved, true);
  assert.equal(testsProveIt(result), false);
});

test("Lesson 02: the empty starter fails everything except 'doesn't change the list'", async () => {
  const result = await runExerciseTests(scores, { content: fs.readFileSync(scores.file, "utf8"), sandbox });
  assert.equal(result.total, 9);
  assert.equal(result.passed, 1);
  assert.equal(result.firstFailingStep, "task1");
});

test("Lesson 02: the classic 'max starts at 0' bug is caught by the negative-numbers test", async () => {
  const buggy = solution("scores.js").replace("let max = scores[0];", "let max = 0;");
  const result = await runExerciseTests(scores, { content: buggy, sandbox });
  const failed = result.tests.filter((t) => !t.ok).map((t) => t.name);
  assert.deepEqual(failed, ["[task3] highest works when every score is negative"]);
  assert.match(result.tests.find((t) => !t.ok).message, /Did your biggest-so-far start at 0\?/);
});

test("an infinite loop in your code fails fast with a clear message, instead of freezing", async () => {
  const started = Date.now();
  const result = await runExerciseTests(scores, { content: "function total(s) { while (true) {} }\n", sandbox });
  assert.ok(Date.now() - started < 12000, `took ${Date.now() - started} ms`);
  const message = result.tests.find((t) => t.step === "task1").message;
  assert.match(message, /total\(\) ran for more than 2 seconds and was stopped\. Is there a loop that never ends\?/);
});

test("testing unsaved code never touches your real file", async () => {
  const before = fs.readFileSync(scores.file, "utf8");
  await runExerciseTests(scores, { content: solution("scores.js"), sandbox });
  assert.equal(fs.readFileSync(scores.file, "utf8"), before);
});

test("every hand-written hint follows the hint-ladder rules", () => {
  for (const exercise of [hello, scores]) {
    for (const step of exercise.meta.steps) {
      assert.equal(step.hints.length, 4, `${step.id}: levels 1-4`);
      for (const level of [0, 1, 2]) {
        const hint = step.hints[level];
        assert.ok(!/```/.test(hint), `${step.id} level ${level + 1} must not contain a code block`);
        assert.equal(looksLikeCode(hint), false, `${step.id} level ${level + 1} must not be real code: ${hint}`);
      }
      assert.match(step.hints[3], /___/, `${step.id} level 4 must have ___ blanks`);
      assert.ok(step.solution && step.solutionExplain, `${step.id} needs a level-5 solution with an explanation`);
      assert.ok(getConcept(step.concept), `${step.id} concept "${step.concept}" needs a card`);
    }
  }
});
