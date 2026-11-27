// The fact-checker must remove invented errors and unchecked "fixed" claims, and nothing else.

import test from "node:test";
import assert from "node:assert/strict";

import { factCheck, hideLongCode, stripCopiedLineNumbers } from "../guards.js";
import { INCIDENT_0613_ANSWER, HELLO_WITH_PRINT, PRINT_RUN_OUTPUT } from "./helpers/incident.js";

test("regression 2026-11-10: the real bad answer loses its invented TypeError and its fake 'fixed / great job'", () => {
  // What really happened: the code, and Node's real output.
  const evidence = `${HELLO_WITH_PRINT}\n${PRINT_RUN_OUTPUT}`;
  const { text, notes } = factCheck(INCIDENT_0613_ANSWER, { evidence, proven: false });
  assert.doesNotMatch(text, /TypeError/);
  assert.doesNotMatch(text, /fixed/i);
  assert.doesNotMatch(text, /great job/i);
  assert.equal(notes.length, 2);
  assert.match(notes[0], /made-up error \(TypeError\)/);
});

test("a real error that IS in the evidence is kept", () => {
  const answer = "FIX: Line 6: The output says ReferenceError: print is not defined. Use the function from the lesson.";
  const { text, notes } = factCheck(answer, { evidence: PRINT_RUN_OUTPUT });
  assert.equal(text, answer);
  assert.deepEqual(notes, []);
});

test("predicting a possible error is allowed (that's teaching, not inventing)", () => {
  const answer = "If name is undefined, calling name.length could cause a TypeError later.";
  assert.equal(factCheck(answer, { evidence: "const name = 'Ana';" }).text, answer);
});

test("claiming to SEE an error that isn't there is removed", () => {
  const answer = "Okay. You're getting a SyntaxError on line 3. Check your brackets.";
  const { text, notes } = factCheck(answer, { evidence: "const x = 1;" });
  assert.equal(text, "Okay. Check your brackets.");
  assert.equal(notes.length, 1);
});

test("'fixed' claims are removed unless a check proved the code works", () => {
  const answer = "GOOD: Clear names.\nSAY: We've fixed the error. Great job!";
  assert.equal(factCheck(answer, { proven: false }).text, "GOOD: Clear names.\nSAY:");
  assert.equal(factCheck(answer, { proven: true }).text, answer);
  assert.equal(factCheck("It works now, nice.", { proven: false }).text, "");
});

test("instructions about fixing are NOT treated as claims", () => {
  const answer = "To fix this, use console.log. That change will fix the error.";
  assert.equal(factCheck(answer, { proven: false }).text, answer);
});

test("code blocks are never edited by the fact-checker", () => {
  const answer = "Here:\n```js\nthrow new TypeError(\"bad input\"); // works now\n```";
  assert.equal(factCheck(answer, { evidence: "" }).text, answer);
});

test("regression (benchmark 2026-11-10): qwen2.5-coder's false 'Good job fixing it!' is caught", () => {
  // The code still uses print and still crashes, but the model said this, word for word:
  const answer = "The error was because `print` was not defined. You changed it to `console.log`, which is correct. Now the code runs without crashing. Good job fixing it! Try running it again to see the output.";
  const { text, notes } = factCheck(answer, { evidence: `${HELLO_WITH_PRINT}\n${PRINT_RUN_OUTPUT}`, proven: false });
  assert.equal(text, "The error was because `print` was not defined.");
  assert.equal(notes.length, 2);
});

test("regression (benchmark 2026-11-10): gemma3's made-up 'You replaced print(a) with console.log(a)' is caught", () => {
  const answer = "Actually, it didn't work perfectly. You replaced `print(a);` with `console.log(a);`. That function is standard.";
  const { text } = factCheck(answer, { evidence: HELLO_WITH_PRINT });
  assert.equal(text, "Actually, it didn't work perfectly. That function is standard.");
});

test("a TRUE claim about your change is kept (your code really contains it)", () => {
  const answer = "You replaced print with console.log, which is how JavaScript prints.";
  assert.equal(factCheck(answer, { evidence: 'console.log("Hello");', proven: true }).text, answer);
});

test("instructions like 'Once you've fixed it' are not claims", () => {
  const answer = "Once you've fixed it, run node hello.js again. If you fixed the name, the error goes away.";
  assert.equal(factCheck(answer, { proven: false }).text, answer);
});

test("regression (benchmark): 'see if it runs without errors' is an instruction, not a claim", () => {
  const answer = "TEST IT: Try running node app.js with console.log instead of print, and see if it runs without errors. Does it work now?";
  assert.equal(factCheck(answer, { proven: false }).text, answer);
});

test("regression (real AI, 2026-11-11): line numbers copied into code are stripped, nothing else changes", () => {
  const copied = "Here:\n```javascript\n  1| function greet(name) {\n  2|   return \"Hello, \" + name;\n  3| }\n```\nLine 2 returns it.";
  assert.equal(stripCopiedLineNumbers(copied), "Here:\n```javascript\nfunction greet(name) {\n  return \"Hello, \" + name;\n}\n```\nLine 2 returns it.");
  const normal = "```js\nconst x = a | b;\nconsole.log(x);\n```";
  assert.equal(stripCopiedLineNumbers(normal), normal, "real code with | is left alone");
});

test("Learning Mode hides long code blocks but keeps short snippets", () => {
  const short = "Try ```js\nconsole.log(x);\n```";
  assert.equal(hideLongCode(short).hidden, 0);
  const long = "Answer:\n```js\nfunction greet(name) {\n  return `Hi ${name}`;\n}\nconsole.log(greet('A'));\n```";
  const result = hideLongCode(long);
  assert.equal(result.hidden, 1);
  assert.doesNotMatch(result.text, /function greet/);
  assert.match(result.text, /Code hidden in Learning Mode/);
});
