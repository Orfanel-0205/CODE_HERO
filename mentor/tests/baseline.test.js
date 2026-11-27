// Baseline tests: they pin down how the existing modules behave, so later changes can't silently break them.

import test from "node:test";
import assert from "node:assert/strict";

import { findErrors } from "../errors.js";
import { parseSections, extractSay } from "../prompts.js";
import { prepareForSpeech } from "../voicevox.js";

test("errors.js finds real error output and ignores normal code", () => {
  const cases = [
    [["const x = 1;", "throw new Error('boom');", "catch (error) {"], false],
    [["TypeError: Cannot read properties of undefined (reading 'length')"], true],
    [["Traceback (most recent call last):", '  File "a.py", line 3'], true],
    [["'nod' is not recognized as an internal or external command,"], true],
    [["  3 passing", "  2 failing"], true],
    [["Hello, Ana!", "All tests passed"], false],
    // The real Node.js output from the 2026-11-10 incident:
    [["C:\\CODE_HERO\\hello.js:6", "print(a);", "^", "", "ReferenceError: print is not defined"], true],
  ];
  for (const [lines, expected] of cases) {
    assert.equal(Boolean(findErrors(lines)), expected, `lines: ${JSON.stringify(lines)}`);
  }
});

test("errors.js returns the error with a little context and a stable signature", () => {
  const found = findErrors(["line a", "line b", "ReferenceError: print is not defined", "    at Object.<anonymous>"]);
  assert.match(found.text, /ReferenceError: print is not defined/);
  assert.match(found.text, /line b/);
  assert.equal(found.signature, "referenceerrorprintisnotdefined");
});

test("parseSections reads GOOD/FIX/HINT/TEST IT/SAY, even with bold labels", () => {
  const s = parseSections("**GOOD:** Nice names.\nFIX: Line 6: print does not exist.\nmore detail\nHINT: Check the lesson.\nTEST IT: Try greet().\nSAY: \"Keep going!\"");
  assert.equal(s.good, "Nice names.");
  assert.equal(s.fix, "Line 6: print does not exist.\nmore detail");
  assert.equal(s.hint, "Check the lesson.");
  assert.equal(s.test, "Try greet().");
  assert.equal(s.say, "Keep going!");
});

test("extractSay uses the SAY line, or the first two sentences when there isn't one", () => {
  assert.equal(extractSay("GOOD: ok\nSAY: Great start."), "Great start.");
  assert.equal(extractSay("First one. Second one. Third one."), "First one. Second one.");
});

test("prepareForSpeech turns numbers into English words and removes Markdown and emoji", () => {
  assert.equal(prepareForSpeech("Check **line 6** 🎉", "english"), "Check line six");
  assert.equal(prepareForSpeech("line 42 and 105", "english"), "line forty two and one hundred five");
  assert.equal(prepareForSpeech("6行目を見て", "japanese"), "6行目を見て");
});
