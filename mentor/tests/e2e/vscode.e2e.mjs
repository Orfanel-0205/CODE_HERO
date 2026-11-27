// End-to-end with the REAL VS Code and the installed Kiritan extension, plus the real Kiritan window (fake AI).
// It opens files in your VS Code with `code -r` to make the extension share them.
// It uses its OWN throwaway copy of the print bug (lessons/phase-1-javascript/_e2e-vscode-<id>/), so it never
// depends on, or touches, your real hello.js (a test once failed because you had already fixed yours).
// Run: node tests/e2e/vscode.e2e.mjs   (close Kiritan first; the extension must be installed)

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { launchApp, check, ROOT, MENTOR } from "./cdp.mjs";
import { startFakeOllama } from "../helpers/fake-ollama.js";
import { HELLO_WITH_PRINT } from "../helpers/incident.js";

// A NEW folder name every run: VS Code keeps the tab of the deleted copy open, and when the same path came back,
// its TypeScript checker kept treating it as a loose file with browser settings (no jsconfig, so no `print` error).
// That failed this test twice on 2026-11-28 until VS Code was reloaded (M0 Step 3, finding 6).
const fixtureName = `_e2e-vscode-${Date.now().toString(36)}`;
const fixtureDir = path.join(ROOT, "lessons", "phase-1-javascript", fixtureName);
const hello = path.join(fixtureDir, "hello.js");
const lesson = path.join(ROOT, "lessons", "phase-1-javascript", "01-hello", "LESSON.md");
fs.rmSync(fixtureDir, { recursive: true, force: true });
fs.mkdirSync(fixtureDir, { recursive: true });
fs.writeFileSync(hello, HELLO_WITH_PRINT);
const openInVSCode = (file) => execFileSync("cmd", ["/c", "code", "-r", file], { stdio: "ignore", windowsHide: true });
const out = path.join(MENTOR, "bench", "results");
fs.mkdirSync(out, { recursive: true });

const fake = await startFakeOllama();
fake.respond = () => "The message means JavaScript has no function called print.\nSAY: JavaScript has no print function. Check the lesson for the right one.";
const app = await launchApp({ env: { MENTOR_OLLAMA_URL: fake.url }, port: 9243 });
const { evaluate, waitFor } = app;
let failed = false;

try {
  console.log("VS Code e2e (real VS Code + extension, real window, fake AI)");
  await waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent) || document.getElementById("status").textContent.includes("VS Code")`, 60000);

  // Switching files makes the extension share the newly active one.
  openInVSCode(lesson);
  await new Promise((r) => setTimeout(r, 1500));
  openInVSCode(hello);

  await waitFor("VS Code connected", `document.getElementById("vscode-badge").classList.contains("on")`, 45000);
  check(true, "the extension connected to Kiritan (badge is on)");
  await waitFor("hello.js shared", `document.getElementById("code-file").textContent.includes(${JSON.stringify(`${fixtureName}/hello.js`)})`, 30000);
  check(true, `Kiritan shows the live file: "${await evaluate(`document.getElementById("code-file").textContent`)}"`);

  // VS Code's own type checker needs a few seconds to start, then reports print as unknown.
  try {
    await waitFor("VS Code problem for print", `document.getElementById("problem-text").textContent.includes("print")`, 45000);
    check(true, `VS Code's real problem reached Kiritan: "${await evaluate(`document.getElementById("problem-text").textContent`)}"`);
    const marked = await evaluate(`document.querySelectorAll("#code-view .line.problem").length`);
    check(marked >= 1, `${marked} problem line(s) marked in the live Code tab`);

    await evaluate(`document.getElementById("btn-explain-problem").click()`);
    await waitFor("problem explained", `document.getElementById("review-title").textContent.startsWith("VS Code problem on line")`, 20000);
    await waitFor("done", `/Done in/.test(document.getElementById("status").textContent)`, 20000);
    const prompt = fake.requests.filter((r) => r.path === "/api/chat").at(-1).body.messages.at(-1).content;
    check(/Cannot find name 'print'/.test(prompt), "the 💡 Explain button sent VS Code's real message to the AI");
  } catch (err) {
    console.log(`  ⚠ ${err.message}. (VS Code's checker may still be starting, or jsconfig wasn't picked up yet.)`);
    failed = true;
  }
  await evaluate(`showTab("code")`);
  await app.screenshot(path.join(out, "e2e-vscode-live.png"));
  await evaluate(`showTab("review")`);
  await app.screenshot(path.join(out, "e2e-vscode-problem.png"));
  check(app.pageErrors.length === 0, `no errors inside the window${app.pageErrors.length ? `: ${app.pageErrors.join(" | ")}` : ""}`);
} catch (err) {
  failed = true;
  console.error(`  ✖ ${err.message}`);
} finally {
  const quitOk = await app.quit();
  await fake.close();
  fs.rmSync(fixtureDir, { recursive: true, force: true }); // (VS Code may keep its tab open, marked "deleted")
  console.log(quitOk ? "  ✔ app quit cleanly" : "  ✖ app had to be killed");
  const bridgeFile = path.join(process.env.USERPROFILE, ".code-hero", "bridge.json");
  console.log(fs.existsSync(bridgeFile) ? "  ✖ bridge.json was left behind" : "  ✔ bridge.json removed on quit");
}
process.exit(failed ? 1 : 0);
