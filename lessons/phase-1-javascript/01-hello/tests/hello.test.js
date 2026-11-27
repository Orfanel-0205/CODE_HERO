// Tests for Lesson 01. Run them yourself with:  node --test   (in the 01-hello folder)
// Each test name starts with the task it checks, like [task1].
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { exerciseFile, loadExercise, needFunction } = require("../../../_kit/kit.js");

const loaded = loadExercise(exerciseFile(path.join(__dirname, "..", "hello.js")));
const greetings = loaded.output.filter((line) => /^Hello, .+!$/.test(line) && line !== "Hello, CODE_HERO!");

test("[run] your file runs without crashing", () => {
  assert.equal(loaded.error, null, `Your file crashed: ${loaded.error}`);
});

test("[task1] prints Hello, CODE_HERO!", () => {
  assert.ok(loaded.output.includes("Hello, CODE_HERO!"), `I expected a line that is exactly: Hello, CODE_HERO!  Your output was: ${JSON.stringify(loaded.output.slice(0, 3))}`);
});

test("[task2] prints one sentence built with a template string", () => {
  const usesTemplate = /`[^`]*\$\{[^}]+\}[^`]*\$\{[^}]+\}[^`]*`/.test(loaded.code);
  assert.ok(usesTemplate, "I couldn't find a template string with two ${...} values (one for your name, one for your dream job).");
  const sentence = loaded.output.find((line) => !/^Hello, .+!$/.test(line));
  assert.ok(sentence, "I couldn't find your sentence in the output.");
});

test("[task3] greet(name) RETURNS \"Hello, <name>!\"", () => {
  const greet = needFunction(loaded, "greet");
  assert.equal(greet("Ana"), "Hello, Ana!", "greet(\"Ana\") should return the text \"Hello, Ana!\"");
});

test("[task3] greet is called with 3 different names and printed", () => {
  assert.ok(new Set(greetings).size >= 3, `I expected 3 printed greetings like "Hello, Bob!". I found: ${JSON.stringify(greetings)}`);
});

test("[task4] greet() with no name returns \"Hello, stranger!\"", () => {
  const greet = needFunction(loaded, "greet");
  assert.equal(greet(), "Hello, stranger!", "greet() with no name should return \"Hello, stranger!\"");
});
