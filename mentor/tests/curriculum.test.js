// The teaching content must be correct: every example runs and prints what the card says,
// and every "what does this print?" answer is proven by actually running the code.

import test from "node:test";
import assert from "node:assert/strict";
import util from "node:util";
import vm from "node:vm";

import {
  CONCEPTS, ERROR_CARDS, getConcept, conceptName, findConceptInText, pickQuestion, gradeAnswer,
  explainErrorMessage, parseError,
} from "../curriculum.js";
import { analyzeCode, parseJs } from "../analysis.js";
import { PRINT_RUN_OUTPUT } from "./helpers/incident.js";

// Runs code like Node would, and returns exactly what it prints.
function run(code) {
  const lines = [];
  const capture = (...args) => lines.push(util.format(...args));
  vm.runInNewContext(code, { console: { log: capture, info: capture, warn: capture, error: capture } }, { timeout: 1000 });
  return lines.join("\n");
}

test("every concept card is complete, with unique ids and at least two check questions", () => {
  const ids = new Set();
  for (const c of CONCEPTS) {
    for (const field of ["id", "name", "explain", "why", "example", "exampleOutput", "realWorld", "tryIt", "say"]) {
      assert.ok(typeof c[field] === "string" && c[field].length > 0, `${c.id}.${field}`);
    }
    assert.ok(!ids.has(c.id), `duplicate id ${c.id}`);
    ids.add(c.id);
    assert.ok(c.questions.length >= 2, `${c.id} needs 2+ questions`);
    for (const q of c.questions) {
      assert.ok(Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.choices.length, `${q.id} answer index`);
      assert.ok(q.explain && q.question, `${q.id} text`);
    }
  }
});

test("every example runs and prints exactly what the card says", () => {
  for (const c of CONCEPTS) {
    assert.equal(run(c.example), c.exampleOutput, `example of ${c.id}`);
  }
});

test("every 'what does this print?' answer is proven by running the code", () => {
  let checked = 0;
  for (const c of CONCEPTS) {
    for (const q of c.questions) {
      if (q.code) assert.ok(parseJs(q.code).ast, `${q.id} code must be valid JavaScript`);
      if (!q.output) continue;
      assert.equal(run(q.code), q.choices[q.answer], `${q.id}: the marked answer must be the real output`);
      const others = q.choices.filter((_, i) => i !== q.answer);
      assert.ok(!others.includes(q.choices[q.answer]), `${q.id}: the answer must be unique`);
      checked++;
    }
  }
  assert.ok(checked >= 15, `only ${checked} output questions were checked`);
});

test("every Stage 1 concept the code reader detects has a card", () => {
  const sample = [
    'const name = "Ana";', "let n = 1 + 2;", "console.log(`${name} ${n}`);", "if (n === 3) {}",
    "for (const x of [1]) {}", "function f(a = 1) { return a; }", "const o = { a: 1 };", "try {} catch (e) {}",
  ].join("\n");
  for (const { id } of analyzeCode(sample).concepts) {
    assert.ok(getConcept(id), `no card for detected concept "${id}"`);
  }
  assert.equal(conceptName("async"), "async", "concepts without a card still get a readable name");
});

test("finding a concept in what you typed", () => {
  assert.equal(findConceptInText("teach me loops")?.id, "loops");
  assert.equal(findConceptInText("What is a template string?")?.id, "template-strings");
  assert.equal(findConceptInText("explain return values please")?.id, "parameters-return");
  assert.equal(findConceptInText("how do I use console.log")?.id, "console-output");
  assert.equal(findConceptInText("the weather is nice"), null);
});

test("questions are picked in order and graded by code", () => {
  const first = pickQuestion("loops");
  assert.equal(first.id, "loops-1");
  assert.equal(pickQuestion("loops", { exclude: ["loops-1"] }).id, "loops-2");
  assert.equal(gradeAnswer("loops-1", 1).correct, true);
  const wrong = gradeAnswer("loops-1", 0);
  assert.equal(wrong.correct, false);
  assert.equal(wrong.answer, 1);
  assert.match(wrong.explain, /0 \+ 2 \+ 4 \+ 6 = 12/);
});

test("error cards are complete, and real Node.js errors are read correctly", () => {
  for (const card of ERROR_CARDS) {
    assert.ok(card.meaning && card.causes.length && card.howToFind.length && card.patterns.length, card.type);
  }
  assert.deepEqual(parseError(PRINT_RUN_OUTPUT), { type: "ReferenceError", message: "print is not defined", file: "hello.js", line: 6 });
  assert.equal(parseError("all good"), null);
  const { card, pattern } = explainErrorMessage("ReferenceError", "print is not defined");
  assert.equal(card.type, "ReferenceError");
  assert.match(pattern.explain, /looked for this name everywhere/);
  assert.equal(explainErrorMessage("TypeError", "Cannot read properties of undefined (reading 'length')").pattern.match, "Cannot read properties of undefined");
});
