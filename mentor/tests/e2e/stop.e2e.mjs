// End-to-end: the real window with a FAKE AI (so timing is controlled).
// Checks the Stop button stops speech AND generation, plus the new mode buttons.
// Needs VOICEVOX installed (for real speech). Run: node tests/e2e/stop.e2e.mjs

import fs from "node:fs";
import path from "node:path";

import { launchApp, RECORD_SPEECH, check, installRecorder, checkNoEditorContext, voiceDiagnostics, fileState, REAL_BRIDGE_FILE, ROOT } from "./cdp.mjs";
import { startFakeOllama } from "../helpers/fake-ollama.js";
import { HELLO_WITH_PRINT } from "../helpers/incident.js";

const fake = await startFakeOllama();
// M2 Step 1 (D1): Full review reviews the file you saved THIS session (no VS Code here). Before D1 it fell back to the
// newest file on disk, so this suite reviewed whichever of your real lesson files was newest. Now it saves its own.
const fixtureDir = path.join(ROOT, "lessons", "_e2e-stop");
const out = path.join(import.meta.dirname, "..", "..", "bench", "results");
fs.mkdirSync(out, { recursive: true });
const startedAt = Date.now();
const realBridgeBefore = fileState(REAL_BRIDGE_FILE);
// The bridge is OFF: this suite never needs VS Code (bridge isolation, 2026-11-29: with it on, your normal VS Code
// connected to the test app and sent it your open file).
const app = await launchApp({ env: { MENTOR_OLLAMA_URL: fake.url, MENTOR_NO_BRIDGE: "1" }, port: 9241 });
const { evaluate, waitFor } = app;
let failed = false;

try {
  console.log("Stop e2e (fake AI, real window + voice)");
  await installRecorder(app);
  await waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent) || document.getElementById("status").textContent.includes("voice is ready")`, 60000);
  await evaluate(RECORD_SPEECH);
  await waitFor("voice engine ready", `!document.getElementById("portrait").classList.contains("hidden")`, 60000);

  // 1. Stop while she's TALKING.
  fake.respond = () => "Here is my answer.\nSAY: This is a deliberately long sentence so that the voice keeps talking for several seconds while the test presses the stop button.";
  await evaluate(`window.mentor.ask("Say something long")`);
  await waitFor("answer finished", `/Done in/.test(document.getElementById("status").textContent)`, 20000);
  await waitFor("voice playing", `Boolean(ui.audio && !ui.audio.paused)`, 40000);
  check(await evaluate(`!document.getElementById("btn-stop").classList.contains("hidden")`), "Stop button is visible while she talks");
  let t0 = Date.now();
  await evaluate(`document.getElementById("btn-stop").click()`);
  await waitFor("speech stopped", `ui.audio === null && !ui.speaking`, 2000);
  check(Date.now() - t0 < 1000, `speech stopped within 1 s (${Date.now() - t0} ms)`);
  check(await evaluate(`document.getElementById("btn-stop").classList.contains("hidden")`), "Stop button hides again");

  // 2. Stop while she's THINKING (generation in progress).
  fake.chunkDelayMs = 150;
  fake.respond = () => "word ".repeat(600);
  const abortedBefore = fake.aborted;
  const speechesBefore = await evaluate("window.__speeches.length");
  await evaluate(`window.mentor.ask("Write a very long answer")`);
  await waitFor("streaming started", `document.getElementById("review-body").textContent.length > 20`, 10000);
  t0 = Date.now();
  await evaluate(`document.getElementById("btn-stop").click()`);
  await waitFor("generation cancelled", `document.getElementById("review-body").textContent.includes("⏹ Stopped.")`, 3000);
  const elapsed = Date.now() - t0;
  check(elapsed < 1000, `generation cancelled within 1 s (${elapsed} ms)`);
  await new Promise((r) => setTimeout(r, 500));
  check(fake.aborted > abortedBefore, "the AI request was really closed (Ollama stops generating)");
  check(await evaluate("window.__speeches.length") === speechesBefore, "a cancelled answer is never spoken");
  check(/Stopped/.test(await evaluate(`document.getElementById("status").textContent`)), "status says Stopped");

  // 3. She still works after Stop.
  fake.chunkDelayMs = 0;
  fake.respond = () => "Still here.\nSAY: Still here.";
  await evaluate(`window.mentor.ask("Are you still there?")`);
  await waitFor("works after stop", `document.getElementById("review-body").textContent.includes("Still here")`, 10000);
  check(true, "she answers normally after Stop");

  // 4. Learning / Engineering toggle and Full review.
  await evaluate(`document.getElementById("btn-review-mode").click()`);
  await waitFor("engineering mode", `document.getElementById("btn-review-mode").textContent.includes("Engineering")`, 3000);
  await evaluate(`document.getElementById("btn-review-mode").click()`);
  await waitFor("learning mode", `document.getElementById("btn-review-mode").textContent.includes("Learning")`, 3000);
  check(true, "the mode button switches Learning ⇄ Engineering");
  // Save a lesson file (a per-run marker, so it always counts as a change), as you would before a Full review.
  fake.respond = () => "GOOD: Clear names.\nFIX: print isn't JavaScript.\nHINT: Look at line 6.\nTEST IT: Run it.\nSAY: Look at line 6.";
  fs.rmSync(fixtureDir, { recursive: true, force: true });
  fs.mkdirSync(fixtureDir, { recursive: true });
  fs.writeFileSync(path.join(fixtureDir, "hello.js"), `${HELLO_WITH_PRINT}\n// e2e run ${startedAt}\n`);
  await waitFor("review on save", `/Done in/.test(document.getElementById("status").textContent) && document.getElementById("review-title").textContent.includes("_e2e-stop")`, 30000);
  fake.respond = () => "### A. Your current code\nPrints greetings.\n### B. Review\n- [Incorrect] Line 6: print doesn't exist in JavaScript.\n- [Optional] Use template strings.\n### C. Senior engineer's implementation\n```js\nconst greeting = \"Hello, CODE_HERO!\";\nconsole.log(greeting);\n```\n### D. Explanation of changes\nconsole.log is how JavaScript prints.\n### E. Alternative approaches\nNot needed here.\n### F. Practical exercise\nRewrite Task 2 with a template string.\nSAY: Use console.log to print in JavaScript.";
  await evaluate(`document.getElementById("btn-full").click()`);
  await waitFor("full review rendered", `document.getElementById("review-title").textContent.startsWith("Full review") && document.querySelectorAll("#review-body .eng-section").length >= 5`, 20000);
  check(await evaluate(`document.getElementById("review-title").textContent.includes("_e2e-stop")`), "Full review reviewed the file saved this session (D1), not the newest file on disk");
  const implLabel = await evaluate(`document.querySelector(".impl-check")?.textContent ?? ""`);
  check(implLabel.startsWith("✓"), `Kiritan's implementation was checked ("${implLabel}")`);
  check(await evaluate(`document.querySelectorAll("#review-body .chip.incorrect").length`) >= 1, "finding labels show as colored chips");
  check(await evaluate(`document.getElementById("btn-review-mode").textContent.includes("Learning")`), "Full review didn't change the mode");
  await app.screenshot(path.join(out, "e2e-full-review.png"));

  // 5. Bridge isolation: no VS Code context can reach this test app.
  await checkNoEditorContext(app, { devtoolsPort: 9241, aiTexts: fake.requests.filter((r) => r.path === "/api/chat").map((r) => JSON.stringify(r.body)), realBridgeBefore });
  check(app.pageErrors.length === 0, `no errors inside the window${app.pageErrors.length ? `: ${app.pageErrors.join(" | ")}` : ""}`);
} catch (err) {
  failed = true;
  console.error(`  ✖ ${err.message}`);
} finally {
  // Printed on every run (pass or fail), so a failed run can be compared with passing ones.
  console.log(await voiceDiagnostics(app, { since: startedAt }).catch(() => "  voice diagnostics: unavailable (the window was already closed)"));
  const quitOk = await app.quit();
  console.log(quitOk ? "  ✔ app quit cleanly" : "  ✖ app had to be killed");
  await fake.close();
  fs.rmSync(fixtureDir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
