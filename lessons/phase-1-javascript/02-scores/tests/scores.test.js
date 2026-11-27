// Tests for Lesson 02. Run them yourself with:  node --test   (in the 02-scores folder)
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { exerciseFile, loadExercise, needFunction } = require("../../../_kit/kit.js");

const loaded = loadExercise(exerciseFile(path.join(__dirname, "..", "scores.js")));

test("[task1] total adds up all the scores", () => {
  const total = needFunction(loaded, "total");
  assert.equal(total([90, 75, 60]), 225, "total([90, 75, 60]) should be 225");
  assert.equal(total([5]), 5, "total([5]) should be 5");
});

test("[task1] total of an empty list is 0", () => {
  assert.equal(needFunction(loaded, "total")([]), 0, "total([]) should be 0 (nothing to add up)");
});

test("[task2] average divides the total by how many scores there are", () => {
  const average = needFunction(loaded, "average");
  assert.equal(average([90, 75, 60]), 75, "average([90, 75, 60]) should be 75");
  assert.equal(average([1, 2]), 1.5, "average([1, 2]) should be 1.5");
});

test("[task3] highest finds the biggest score", () => {
  const highest = needFunction(loaded, "highest");
  assert.equal(highest([3, 9, 2]), 9, "highest([3, 9, 2]) should be 9");
  assert.equal(highest([7]), 7, "highest([7]) should be 7");
});

test("[task3] highest works when every score is negative", () => {
  assert.equal(needFunction(loaded, "highest")([-5, -2, -9]), -2, "highest([-5, -2, -9]) should be -2. (Did your biggest-so-far start at 0?)");
});

test("[task3] highest uses a loop, not Math.max", () => {
  assert.ok(!/Math\.max/.test(loaded.code), "Write the loop yourself this time, without Math.max.");
  assert.ok(/\bfor\s*\(|\.forEach\(|\bwhile\s*\(/.test(loaded.code), "I couldn't find a loop.");
});

test("[task4] average of an empty list is 0, not NaN", () => {
  assert.equal(needFunction(loaded, "average")([]), 0, "average([]) should be 0. Dividing by zero items gives NaN.");
});

test("[task4] highest of an empty list is null", () => {
  assert.equal(needFunction(loaded, "highest")([]), null, "highest([]) should be null (there's no biggest score in an empty list)");
});

test("[task4] your functions don't change the list they're given", () => {
  const list = [3, 1, 2];
  for (const name of ["total", "average", "highest"]) needFunction(loaded, name)(list);
  assert.deepEqual(list, [3, 1, 2], "The original list was changed. Don't sort or modify the input.");
});
