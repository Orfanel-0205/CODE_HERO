// End-to-end for Phase 3 in the real window (fake AI, no VS Code bridge):
// tests + hint ladder, Teach mode (8 steps + quiz), Debug mode (fix verified by a rerun), Pair mode.
// It works in a throwaway copy of Lesson 02 and deletes it afterwards.

import fs from "node:fs";
import path from "node:path";

import { launchApp, check, ROOT, MENTOR } from "./cdp.mjs";
import { startFakeOllama } from "../helpers/fake-ollama.js";

const source = path.join(ROOT, "lessons", "phase-1-javascript", "02-scores");
const lesson = path.join(ROOT, "lessons", "phase-1-javascript", "_e2e-teach");
const file = path.join(lesson, "scores.js");
const out = path.join(MENTOR, "bench", "results");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(lesson, { recursive: true, force: true });
fs.cpSync(source, lesson, { recursive: true });
const fake = await startFakeOllama();
fake.respond = () => "GOOD: You started.\nFIX: Line 5: total returns nothing yet.\nHINT: Think about a running total.\nTEST IT: Try an empty list.\nSAY: Let's build total step by step.";
const app = await launchApp({ env: { MENTOR_OLLAMA_URL: fake.url, MENTOR_NO_BRIDGE: "1" }, port: 9244 });
const { evaluate, waitFor } = app;
const click = (container, text) => evaluate(`(() => {
  const b = [...document.querySelectorAll(${JSON.stringify(container)} + " button")].find((x) => x.textContent.includes(${JSON.stringify(text)}) && !x.disabled);
  if (!b) throw new Error("No button: " + ${JSON.stringify(text)});
  b.click();
  return true;
})()`);
const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`);
const chatCount = () => fake.requests.filter((r) => r.path === "/api/chat").length;
let failed = false;

try {
  console.log("Teach e2e (Phase 3: modes, hint ladder, tests; fake AI)");
  await waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 60000);

  // ---- Save a file: tests run, the first failing step becomes the problem ----
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("// your code here", "let sum = 0;"));
  await waitFor("tests panel", `document.getElementById("tests-panel").textContent.includes("tests passing")`, 30000);
  check(/1\/9 tests passing/.test(await text("#tests-panel")), `tests ran on save: "${(await text("#tests-panel summary")).trim()}"`);
  await waitFor("hint panel", `!document.getElementById("hint-panel").classList.contains("hidden")`, 15000);
  check((await text("#hint-panel")).includes("total(scores): add up all the scores"), "the first failing step became the problem");

  // ---- Hint ladder: hand-written, no AI; the solution waits for an attempt ----
  const before = chatCount();
  await click("#hint-panel", "More help");
  await waitFor("hint 1", `document.querySelectorAll("#hint-panel .hint").length === 1`, 5000);
  await click("#hint-panel", "More help");
  await waitFor("hint 2", `document.querySelectorAll("#hint-panel .hint").length === 2`, 5000);
  check((await text("#hint-panel")).includes("what number would you start with"), "level 1 is a guiding question");
  check(chatCount() === before, "the lesson's hints used no AI");
  await click("#hint-panel", "Show solution");
  await waitFor("confirm", `document.getElementById("hint-panel").textContent.includes("haven't tried a change yet")`, 5000);
  check(true, "Show solution asks first, because you haven't tried yet");
  await click("#hint-panel", "I'll try first");
  await app.screenshot(path.join(out, "e2e-teach-hints.png"));

  // ---- Teach mode: "teach me loops" → 8 steps → quiz graded by code ----
  await waitFor("concept chips", `document.querySelectorAll("#concept-chips .concept-chip:not(.nocard)").length > 0`, 10000);
  check(true, `concept chips show what the code uses: ${(await text("#concept-chips")).replace("Your code uses:", "").trim()}`);
  await evaluate(`document.getElementById("ask-input").value = "teach me loops"; document.getElementById("ask-form").requestSubmit();`);
  await waitFor("teach step 1", `document.getElementById("mode-panel").textContent.includes("Step 1 of 8")`, 5000);
  check((await text("#mode-panel")).includes("Loops"), "typing 'teach me loops' opened Teach mode at step 1");
  for (let step = 2; step <= 4; step++) {
    await click("#mode-panel", "Next");
    await waitFor(`step ${step}`, `document.getElementById("mode-panel").textContent.includes("Step ${step} of 8")`, 5000);
  }
  check((await text("#mode-panel")).includes("apple"), "step 4 shows the hand-written example and its output");
  fake.respond = () => "Your loop will go on line 6, inside total.\nSAY: Your loop goes inside total.";
  await click("#mode-panel", "Next");
  await waitFor("step 5 AI", `document.getElementById("mode-panel").textContent.includes("inside total")`, 15000);
  check(true, "step 5 connected the concept to your code (the only AI step)");
  for (let step = 6; step <= 8; step++) {
    await click("#mode-panel", "Next");
    await waitFor(`step ${step}`, `document.getElementById("mode-panel").textContent.includes("Step ${step} of 8")`, 5000);
  }
  await evaluate(`[...document.querySelectorAll("#mode-panel .choice")].find((b) => b.textContent.trim() === "12").click()`);
  await waitFor("quiz graded", `document.querySelector("#mode-panel .feedback") !== null`, 5000);
  check((await text("#mode-panel .feedback")).startsWith("✓ Correct!"), "the quiz was graded by code: correct");
  await app.screenshot(path.join(out, "e2e-teach-quiz.png"));
  await click("#mode-panel", "Finish");

  // ---- Debug mode: real error → read it → fix → verified only by a rerun ----
  fs.writeFileSync(file, `print("start");\n${fs.readFileSync(file, "utf8")}`);
  await sleep(4500); // let review-on-save finish
  await waitFor("idle", `!document.getElementById("btn-stop").offsetParent`, 30000);
  await evaluate(`document.querySelector('#mode-bar button[data-mode="debug"]').click()`);
  await waitFor("debug panel", `document.getElementById("mode-panel").textContent.includes("Start debugging")`, 5000);
  await click("#mode-panel", "Start debugging");
  await waitFor("debug step 1", `document.getElementById("mode-panel").textContent.includes("Step 1 of 5")`, 15000);
  check((await text("#mode-panel .error-box")).includes("ReferenceError: print is not defined"), "Debug started from the REAL error");
  await click("#mode-panel", "ReferenceError");
  await evaluate(`document.getElementById("debug-line").value = "1"`);
  await click("#mode-panel", "Check");
  await waitFor("line graded", `document.querySelectorAll("#mode-panel .feedback.good").length === 2`, 5000);
  check(true, "error type and line were graded by code");
  await click("#mode-panel", "Next"); // 2
  check((await text("#mode-panel")).includes("looked for this name everywhere"), "step 2 explains the error from the hand-written card");
  await click("#mode-panel", "Next"); // 3
  await click("#mode-panel", "Next"); // 4
  await app.screenshot(path.join(out, "e2e-teach-debug.png"));
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('print("start");\n', ""));
  await waitFor("verified", `document.getElementById("mode-panel").textContent.includes("Step 5 of 5")`, 30000);
  check((await text("#mode-panel")).includes("runs with no errors now"), "'fixed' appeared only after Kiritan really ran it again");
  await click("#mode-panel", "Save and finish");

  // ---- Pair mode on the exercise: the lesson's steps, the tests decide ----
  await waitFor("idle again", `!document.getElementById("btn-stop").offsetParent`, 30000);
  await evaluate(`document.querySelector('#mode-bar button[data-mode="pair"]').click()`);
  await evaluate(`document.getElementById("pair-goal").value = "finish the scores exercise"`);
  await click("#mode-panel", "Start pairing");
  await waitFor("pair steps", `document.querySelectorAll("#mode-panel .steps-list li").length === 4`, 10000);
  check(true, "Pair mode used the lesson's 4 steps");
  fs.writeFileSync(file, fs.readFileSync(path.join(MENTOR, "tests", "fixtures", "solutions", "scores.js"), "utf8"));
  await sleep(4500);
  await waitFor("idle 3", `!document.getElementById("btn-stop").offsetParent`, 30000);
  await click("#mode-panel", "Check my step");
  await waitFor("step checked", `document.getElementById("mode-panel").textContent.includes("tests for this step pass")`, 20000);
  check(true, "the tests proved step 1 works (no AI opinion needed)");
  check(/9\/9 tests passing/.test(await text("#tests-panel")), "all 9 tests pass with the finished code");
  await app.screenshot(path.join(out, "e2e-teach-pair.png"));
  await click("#mode-panel", "End");
  check(app.pageErrors.length === 0, `no errors inside the window${app.pageErrors.length ? `: ${app.pageErrors.join(" | ")}` : ""}`);
} catch (err) {
  failed = true;
  console.error(`  ✖ ${err.message}`);
  await app.screenshot(path.join(out, "e2e-teach-failure.png")).catch(() => {});
} finally {
  const quitOk = await app.quit();
  await fake.close();
  fs.rmSync(lesson, { recursive: true, force: true });
  console.log(quitOk ? "  ✔ app quit cleanly" : "  ✖ app had to be killed");
}
process.exit(failed ? 1 : 0);
