// The hint ladder must be enforced in code, whatever the AI writes.

import test from "node:test";
import assert from "node:assert/strict";

import { enforceLevel, canShowSolution, LEVELS } from "../hints.js";
import { parsePlan, parseStepVerdict, rubricFor, engineeringReviewMessages, reviewMessages } from "../prompts.js";

// A "hint" that ignores every rule: it gives away the whole solution.
const LEAKY = [
  "Think about what the function gives back. Try `return \"Hello, \" + name + \"!\";` maybe.",
  "```js",
  "function greet(name) {",
  "  return `Hello, ${name}!`;",
  "}",
  "```",
  "SAY: Return the text.",
].join("\n");

test("levels 1 and 2: no code at all reaches you", () => {
  for (const level of [1, 2]) {
    const { text, removed } = enforceLevel(LEAKY, level);
    assert.doesNotMatch(text, /function greet|return "Hello/, `level ${level}`);
    assert.equal(removed, 2);
    assert.match(text, /Think about what the function gives back/);
  }
});

test("level 3: plain-English pseudocode stays, real JavaScript goes", () => {
  const answer = "```text\n1. Start a total at zero.\n2. Add each score.\n3. Give the total back.\n```\n```\nlet sum = 0;\nfor (const s of scores) sum += s;\n```";
  const { text, removed } = enforceLevel(answer, 3);
  assert.match(text, /Start a total at zero/);
  assert.doesNotMatch(text, /let sum = 0/);
  assert.equal(removed, 1);
});

test("level 4: only code with ___ blanks is allowed", () => {
  const answer = "```js\nfunction total(scores) {\n  let sum = ___;\n  return sum;\n}\n```\n```js\nfunction total(s) { return s.reduce((a, b) => a + b, 0); }\n```";
  const { text, removed } = enforceLevel(answer, 4);
  assert.match(text, /let sum = ___/);
  assert.doesNotMatch(text, /reduce/);
  assert.equal(removed, 1);
});

test("level 5: the full solution is shown unchanged", () => {
  assert.equal(enforceLevel(LEAKY, 5).text, LEAKY);
});

test("the full solution needs an attempt or an explicit confirmation", () => {
  assert.equal(canShowSolution({ attempts: 0 }), false);
  assert.equal(canShowSolution({ attempts: 0 }, { confirmed: true }), true);
  assert.equal(canShowSolution({ attempts: 1 }), true);
  assert.equal(canShowSolution(null, { confirmed: true }), false);
  assert.equal(Object.keys(LEVELS).length, 5);
});

test("a guided-session plan is read into steps, even all on one line", () => {
  const multi = parsePlan("GOAL: Find the biggest number.\nPLAN:\n1. Make a function.\n2. Loop over the list.\n3. Return the biggest.\nCONCEPTS: loops, conditions\nSTEP 1: Write the function.\nTEST IT: Try [3, 9, 2].\nSAY: Let's go.");
  assert.equal(multi.goal, "Find the biggest number.");
  assert.deepEqual(multi.steps, ["Make a function.", "Loop over the list.", "Return the biggest."]);
  assert.equal(multi.concepts, "loops, conditions");
  assert.equal(multi.firstStep, "Write the function.");
  assert.deepEqual(parsePlan("PLAN: 1. Loop 2. Compare 3. Return\nSTEP 1: go").steps, ["Loop", "Compare", "Return"]);
  assert.deepEqual(parsePlan("no plan here").steps, []);
});

test("the step verdict is read from the AI's answer", () => {
  assert.equal(parseStepVerdict("STEP DONE: yes\nGOOD: ok"), "yes");
  assert.equal(parseStepVerdict("**STEP DONE:** Partly."), "partly");
  assert.equal(parseStepVerdict("I think it's fine"), null);
});

test("review depth matches the stage: no SOLID or Big-O talk in Stage 1", () => {
  const ctx = { level: "beginner", senior: false, characterName: "Kiritan", voiceLanguage: "english", stage: 1 };
  const input = { fileLabel: "a.js", codeLanguage: "JavaScript", numberedCode: "  1| x", lessonText: "", ctx };
  const engineering = engineeringReviewMessages(input)[0].content;
  assert.match(engineering, /Stage 1\): focus on correctness, edge cases/);
  assert.match(engineering, /Don't bring up SOLID, design patterns, Big-O/);
  assert.match(reviewMessages({ ...input, focus: "loops" })[1].content, /I'm practicing loops/);
  assert.match(rubricFor(3).focus, /time and space complexity/);
});
