// End-to-end for M0 Step 5 (the sandbox switched on) in the real window, with a fake AI:
//   1. The Today tab shows the self-test result (a seat belt, not a security boundary).
//   2. A lesson file that tries to write OUTSIDE its folder: the evidence bar says it was blocked, and nothing is written.
//      A normal lesson error is labeled "reported by the sandboxed run".
//   3. FAIL CLOSED: a sandbox that can't be set up → a red Today line, and the lesson file is NOT run at all.
// Each launch uses its own temporary folders; the lesson files live in a throwaway lessons/ folder.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { launchApp, check, ROOT, MENTOR } from "./cdp.mjs";
import { startFakeOllama } from "../helpers/fake-ollama.js";
import { readState } from "../../sandbox/firewall.js";

const out = path.join(MENTOR, "bench", "results");
const lessonDir = path.join(ROOT, "lessons", "phase-1-javascript", `_e2e-sandbox-${Date.now().toString(36)}`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-sandbox-e2e-"));
const outside = path.join(tmp, "escaped.txt");
const fake = await startFakeOllama();
fake.respond = () => "GOOD: You tried something.\nFIX: Line 1: look at the evidence.\nHINT: Read the message.\nTEST IT: Run it again.\nSAY: Look at the evidence bar.";
let failed = false;
let app = null;

const todayText = (evaluate) => evaluate(`(() => { showTab("today"); const b = document.getElementById("sandbox-status"); return { text: b.textContent, bad: b.classList.contains("bad"), visible: !b.classList.contains("hidden") }; })()`);
async function reviewOf(name, code) {
  fs.writeFileSync(path.join(lessonDir, name), code);
  await app.waitFor(`review of ${name}`, `document.getElementById("review-title").textContent.includes(${JSON.stringify(name)}) && !document.getElementById("btn-stop").offsetParent && !document.getElementById("evidence").classList.contains("hidden")`, 30000);
  return app.evaluate(`(() => { showTab("review"); const e = document.getElementById("evidence"); return { text: e.textContent, cls: e.className }; })()`);
}

try {
  console.log("Sandbox e2e (M0 Step 5: the sandbox switched on; fake AI)");
  fs.mkdirSync(lessonDir, { recursive: true });

  // ---- 1 + 2. The sandbox on ----
  app = await launchApp({ env: { MENTOR_OLLAMA_URL: fake.url, MENTOR_NO_BRIDGE: "1" }, port: 9255 });
  await app.waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 60000);
  await app.waitFor("self-test", `/self-test passed/.test(document.getElementById("sandbox-status").textContent)`, 30000);
  let line = await todayText(app.evaluate);
  check(line.visible && !line.bad && /🔒 Sandbox: self-test passed \(seat belt, not a security boundary(; plus a firewall rule for its own node\.exe)?\)/.test(line.text), `the Today tab shows the self-test result: "${line.text.slice(0, 80)}..."`);
  // M0 Step 6: when T2 is set up on this laptop, the line must say so (and the self-test then checked the rules).
  if (readState()?.enabled) check(/plus a firewall rule for its own node\.exe/.test(line.text), "T2 is set up here, and the Today line says so");
  await app.screenshot(path.join(out, "e2e-sandbox-today.png"));

  let evidence = await reviewOf("escape.js", `require("fs").writeFileSync(${JSON.stringify(outside)}, "x");\nconsole.log("done");\n`);
  check(/⚠ Blocked by the sandbox: it tried to write outside its sandbox/.test(evidence.text) && /error/.test(evidence.cls), `a write outside the folder is blocked and named: "${evidence.text}"`);
  check(!fs.existsSync(outside), "nothing was written outside the sandbox");
  await app.screenshot(path.join(out, "e2e-sandbox-blocked.png"));

  evidence = await reviewOf("hello.js", 'print("Hello, CODE_HERO!");\n');
  check(/ReferenceError: print is not defined · reported by the sandboxed run/.test(evidence.text), `a normal error says where it comes from: "${evidence.text}"`);
  check(app.pageErrors.length === 0, "no errors in the window");
  await app.quit();
  app = null;

  // ---- 3. FAIL CLOSED ----
  // A sandbox folder whose path has a comma can't be expressed in Node's permission flags, so the self-test fails.
  app = await launchApp({ env: { MENTOR_OLLAMA_URL: fake.url, MENTOR_NO_BRIDGE: "1", MENTOR_SANDBOX_DIR: path.join(tmp, "bad,folder") }, port: 9256 });
  await app.waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 60000);
  await app.waitFor("self-test result", `document.getElementById("sandbox-status").classList.contains("bad")`, 30000);
  line = await todayText(app.evaluate);
  check(line.bad && /🔒 Sandbox unavailable, so Kiritan won't run any code: .*comma/.test(line.text), "a failed self-test is a RED line that says no code will run, and why");
  const marker = path.join(tmp, "ran-anyway.txt");
  evidence = await reviewOf("closed.js", `require("fs").writeFileSync(${JSON.stringify(marker)}, "it ran");\n`);
  check(/Syntax OK · The sandbox is unavailable, so nothing was run/.test(evidence.text), `the lesson file is NOT run: "${evidence.text.slice(0, 90)}..."`);
  check(!fs.existsSync(marker), "fail closed: the code really didn't run (no fallback outside the sandbox)");
  await app.evaluate(`showTab("today")`);
  await app.screenshot(path.join(out, "e2e-sandbox-failclosed.png"));
  check(app.pageErrors.length === 0, "no errors in the window");
  await app.quit();
  app = null;
} catch (err) {
  failed = true;
  console.error(`  ✖ ${err.message}`);
  if (app) await app.screenshot(path.join(out, "e2e-sandbox-failure.png")).catch(() => {});
} finally {
  if (app) await app.quit();
  await fake.close();
  fs.rmSync(lessonDir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? "\nSandbox e2e FAILED" : "\nSandbox e2e passed");
process.exit(failed ? 1 : 0);
