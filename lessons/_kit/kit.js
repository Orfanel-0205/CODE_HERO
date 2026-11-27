// Test helpers for the exercises. You can read this: it's plain JavaScript.
// It runs YOUR file the way Node would, but captures what it prints,
// so a test can check both what your code PRINTS and what your functions RETURN.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const util = require("node:util");
const vm = require("node:vm");

/** The file being tested: Kiritan may point to a copy of your unsaved code, otherwise the normal file. */
function exerciseFile(defaultPath) {
  return process.env.KIRITAN_EXERCISE_FILE || defaultPath;
}

/**
 * Runs a learner file in a sandbox. Returns:
 *   output  every line it printed (console.log)
 *   error   "ReferenceError: print is not defined (line 6)" if it crashed, otherwise null
 *   get(name)  one of your functions (like greet), or undefined
 *   code    the source code, for checks like "uses a loop"
 */
function loadExercise(file) {
  const code = fs.readFileSync(file, "utf8");
  const output = [];
  const capture = (...args) => output.push(util.format(...args));
  const sandbox = { console: { log: capture, info: capture, warn: capture, error: capture }, require, setTimeout, clearTimeout };
  sandbox.module = { exports: {} };
  sandbox.exports = sandbox.module.exports;
  const context = vm.createContext(sandbox);
  const name = path.basename(file);
  let error = null;
  try {
    vm.runInContext(code, context, { filename: name, timeout: 2000 });
  } catch (err) {
    const where = String(err && err.stack).match(new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:(\\d+)`));
    error = `${(err && err.name) || "Error"}: ${err && err.message}${where ? ` (line ${where[1]})` : ""}`;
  }
  const get = (fnName) => {
    if (!/^[A-Za-z_$][\w$]*$/.test(fnName)) return undefined;
    let exists = false;
    try {
      exists = vm.runInContext(`typeof ${fnName} === "function"`, context);
    } catch {
      return undefined; // declared after the line where the file crashed
    }
    if (!exists) return undefined;
    // Calls go through the sandbox with a time limit, so a loop that never ends
    // fails the test after 2 seconds instead of freezing everything.
    return (...args) => {
      context.__kiritanArgs = args;
      try {
        return vm.runInContext(`${fnName}(...__kiritanArgs)`, context, { timeout: 2000 });
      } catch (err) {
        if (err && err.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
          throw new Error(`${fnName}() ran for more than 2 seconds and was stopped. Is there a loop that never ends?`);
        }
        throw err;
      }
    };
  };
  return { output, error, get, code };
}

/** Gets a function or explains clearly why it can't. */
function needFunction(loaded, fnName) {
  const fn = loaded.get(fnName);
  if (typeof fn !== "function") {
    throw new Error(`I can't find a function called ${fnName}.${loaded.error ? ` (Your file crashed first: ${loaded.error})` : " Check the name and the spelling."}`);
  }
  return fn;
}

module.exports = { exerciseFile, loadExercise, needFunction };
