// The code reader must find real concepts and real mistakes, and raise no false alarms.

import test from "node:test";
import assert from "node:assert/strict";

import { analyzeCode, looksLikeCode, describeAnalysis, parseJs } from "../analysis.js";
import { HELLO_WITH_PRINT } from "./helpers/incident.js";

const ids = (list) => list.map((x) => x.id);

test("regression: finds print() in your real hello.js WITHOUT running it", () => {
  const a = analyzeCode(HELLO_WITH_PRINT);
  const unknown = a.mistakes.find((m) => m.id === "unknown-function");
  assert.equal(unknown.name, "print");
  assert.equal(unknown.line, 6);
  assert.deepEqual(unknown.lines, [6, 11, 18]);
  assert.ok(ids(a.concepts).includes("functions"));
  assert.ok(ids(a.concepts).includes("variables"));
  assert.equal(a.functions[0].name, "greet");
  assert.equal(a.functions[0].returnsValue, true);
});

test("finds the five other beginner mistakes", () => {
  const code = [
    "const score = 70;",                                  // 1
    "if (score = 100) { console.log('perfect'); }",       // 2  = in a condition
    "const scores = [1, 2, 3];",                          // 3
    "let total = 0;",                                     // 4
    "for (let i = 0; i <= scores.length; i++) {",         // 5  loop past the end
    "  total = total + scores[i];",                       // 6
    "}",                                                  // 7
    "function greet(name) { console.log('Hi ' + name); }",// 8  prints, doesn't return
    "const message = greet('Ana');",                      // 9  uses the missing result
    "if (total == '6') { score++; }",                     // 10 == and changing a const
  ].join("\n");
  const found = analyzeCode(code).mistakes.map((m) => `${m.id}@${m.line}`);
  assert.deepEqual(found, [
    "assignment-in-condition@2",
    "const-reassign@2",
    "loop-past-end@5",
    "uses-missing-return@9",
    "loose-equality@10",
    "const-reassign@10",
  ]);
});

test("no false alarms on correct code (including the things the detectors look for)", () => {
  const code = [
    "const greet = (name = 'stranger') => `Hello, ${name}!`;",
    "function log(text) { console.log(text); }",
    "log(greet('Ana'));               // result of log is not used: fine",
    "const list = [3, 9, 2];",
    "let max = list[0];",
    "for (let i = 0; i < list.length; i++) { if (list[i] > max) max = list[i]; }",
    "if (max == null) { log('empty'); } // == null is a common, OK pattern",
    "const text = 'print(a) and if (x = 1) inside a string';",
    "// print(\"this is a comment\")",
    "setTimeout(() => log(max), 0);",
  ].join("\n");
  assert.deepEqual(analyzeCode(code).mistakes, []);
});

test("concepts are reported with their lines", () => {
  const a = analyzeCode("const names = ['A', 'B'];\nfor (const n of names) {\n  console.log(`Hi ${n}`);\n}\n");
  const byId = Object.fromEntries(a.concepts.map((c) => [c.id, c.lines]));
  assert.deepEqual(byId.loops, [2]);
  assert.deepEqual(byId["template-strings"], [3]);
  assert.deepEqual(byId["console-output"], [3]);
  assert.ok(byId.arrays.includes(1));
});

test("browser code isn't flagged for browser functions like alert()", () => {
  const a = analyzeCode("document.querySelector('h1').textContent = 'Hi';\nalert('done');\n");
  assert.equal(a.mistakes.length, 0);
});

test("a syntax error is reported with its line instead of crashing", () => {
  const a = analyzeCode("function greet(name {\n  return name;\n}\n");
  assert.equal(a.ok, false);
  assert.equal(a.parseError.line, 1);
  assert.match(describeAnalysis(a), /can't be parsed \(line 1/);
});

test("looksLikeCode tells real JavaScript from plain-English pseudocode", () => {
  assert.equal(looksLikeCode("function total(list) {\n  return 0;\n}"), true);
  assert.equal(looksLikeCode("for (const n of list) sum += n;"), true);
  assert.equal(looksLikeCode("1. Start with total at zero.\n2. Add each score to total.\n3. Return total."), false);
  assert.equal(looksLikeCode("total = total + score"), false, "pseudocode-ish line without JS keywords");
  assert.equal(looksLikeCode("set total to 0, then loop"), false);
});

test("describeAnalysis turns the result into facts for the AI", () => {
  const text = describeAnalysis(analyzeCode(HELLO_WITH_PRINT), (id) => id.toUpperCase());
  assert.match(text, /Line 6: `print\(\)` isn't defined anywhere/);
  assert.match(text, /FUNCTIONS \(line/);
  assert.ok(parseJs("import x from 'y';").ast, "module syntax parses too");
});
