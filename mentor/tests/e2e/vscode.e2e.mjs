// End-to-end with REAL VS Code and the Kiritan extension, plus the real Kiritan window (fake AI).
// Bridge isolation (2026-11-29): the suite starts a DEDICATED VS Code instance (its own throwaway profile, the extension
// loaded from source, one test workspace; tests/e2e/vscode-instance.mjs) that finds the test app through the test's
// own bridge file. Your normal VS Code is never asked to open anything, and can't find the test app.
// (Before: the suite ran `code -r <file>` in YOUR VS Code window, and your extension joined the test app.)
// The workspace is a throwaway folder in lessons/phase-1-javascript/, so VS Code's checker uses the lessons' jsconfig.
// Run: node tests/e2e/vscode.e2e.mjs   (close Kiritan first)

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { launchApp, check, ROOT, MENTOR, bridgeStats, fileState, REAL_BRIDGE_FILE } from "./cdp.mjs";
import { startTestVSCode } from "./vscode-instance.mjs";
import { startFakeOllama } from "../helpers/fake-ollama.js";
import { HELLO_WITH_PRINT } from "../helpers/incident.js";

const MARKER = `KIRITAN-E2E-MARKER-${crypto.randomBytes(6).toString("hex")}`; // checked with includes(), never printed
const fixtureName = `_e2e-vscode-${Date.now().toString(36)}`;
const fixtureDir = path.join(ROOT, "lessons", "phase-1-javascript", fixtureName);
const hello = path.join(fixtureDir, "hello.js");
const other = path.join(fixtureDir, "other.js");
fs.rmSync(fixtureDir, { recursive: true, force: true });
fs.mkdirSync(fixtureDir, { recursive: true });
fs.writeFileSync(hello, `// ${MARKER}\n${HELLO_WITH_PRINT}`);
fs.writeFileSync(other, `// ${MARKER} (the other file)\nconst other = 1;\n`);
// The dedicated instance opens ONLY this folder, so the lessons' jsconfig (type checking on, Node's globals only, which
// is what makes `print` an error) must be inside it. Measured 2026-11-29: without this copy, no problem was reported.
fs.copyFileSync(path.join(ROOT, "lessons", "phase-1-javascript", "jsconfig.json"), path.join(fixtureDir, "jsconfig.json"));
const out = path.join(MENTOR, "bench", "results");
fs.mkdirSync(out, { recursive: true });
const norm = (p) => path.resolve(p).toLowerCase(); // VS Code reports "c:\..." where Node says "C:\..."
const insideFixture = (p) => typeof p === "string" && norm(p).startsWith(`${norm(fixtureDir)}${path.sep}`);

// Your real bridge file must never appear or change while this runs (your normal VS Code connects to what it says).
const realBridgeBefore = fileState(REAL_BRIDGE_FILE);
let realBridgeChanged = 0;
const realBridgeWatch = setInterval(() => { if (fileState(REAL_BRIDGE_FILE) !== realBridgeBefore) realBridgeChanged++; }, 200);

const fake = await startFakeOllama();
fake.respond = () => "The message means JavaScript has no function called print.\nSAY: JavaScript has no print function. Check the lesson for the right one.";
const app = await launchApp({ env: { MENTOR_OLLAMA_URL: fake.url }, port: 9243 });
const { evaluate, waitFor } = app;
let vscode = null;
let failed = false;

try {
  console.log("VS Code e2e (a dedicated VS Code instance + the extension from source, real window, fake AI)");
  await waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent) || document.getElementById("status").textContent.includes("VS Code")`, 60000);
  check(Boolean(app.bridgeFile) && app.bridgeFile.startsWith(app.logDir), "the test app's bridge file is inside its own temp folder");

  // The dedicated instance opens the workspace with other.js, then hello.js: switching files shares the new one.
  vscode = startTestVSCode({ workspace: fixtureDir, files: [other], bridgeFile: app.bridgeFile });
  await waitFor("VS Code connected", `document.getElementById("vscode-badge").classList.contains("on")`, 60000);
  check(true, "the dedicated test VS Code connected to Kiritan (badge is on)");
  vscode.open(hello);
  await waitFor("hello.js shared", `document.getElementById("code-file").textContent.includes(${JSON.stringify(`${fixtureName}/hello.js`)})`, 30000);
  check(true, `Kiritan shows the live file: "${await evaluate(`document.getElementById("code-file").textContent`)}"`);
  check(await evaluate(`typeof ui.code === "string" && ui.code.includes(${JSON.stringify(MARKER)})`), "the fixture's unique test marker arrived (the context really is the test file)");

  // VS Code's own type checker needs a few seconds to start, then reports print as unknown.
  try {
    await waitFor("VS Code problem for print", `document.getElementById("problem-text").textContent.includes("print")`, 60000);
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

  // Bridge isolation, checked at the bridge itself (counted at its first line, before any check). Paths only.
  const stats = await bridgeStats(app.bridgeFile);
  const contexts = stats.contexts;
  const foreign = contexts.filter((c) => !insideFixture(c.file) || c.workspaceFolders.length !== 1 || norm(c.workspaceFolders[0]) !== norm(fixtureDir));
  check(contexts.length >= 2 && foreign.length === 0, `all ${contexts.length} contexts came from the test workspace; ${foreign.length} from anywhere else (no unrelated workspace or editor content)`);
  check(stats.byRoute["/context"] === contexts.length, `every /context that reached the bridge was accepted (${stats.byRoute["/context"]} received, ${contexts.length} accepted)`);
  const rejected = Object.entries(stats.byStatus).filter(([status]) => Number(status) >= 400);
  check(rejected.length === 0, `no request was rejected at the bridge (nothing without the test's token tried: answers ${JSON.stringify(stats.byStatus)})`);
  check(realBridgeChanged === 0 && fileState(REAL_BRIDGE_FILE) === realBridgeBefore, "your real ~/.code-hero/bridge.json never appeared or changed, so your normal VS Code couldn't find the test app");

  await evaluate(`showTab("code")`);
  await app.screenshot(path.join(out, "e2e-vscode-live.png"));
  await evaluate(`showTab("review")`);
  await app.screenshot(path.join(out, "e2e-vscode-problem.png"));
  check(app.pageErrors.length === 0, `no errors inside the window${app.pageErrors.length ? `: ${app.pageErrors.join(" | ")}` : ""}`);
} catch (err) {
  failed = true;
  console.error(`  ✖ ${err.message}`);
} finally {
  vscode?.close();
  const quitOk = await app.quit();
  await fake.close();
  clearInterval(realBridgeWatch);
  fs.rmSync(fixtureDir, { recursive: true, force: true });
  console.log(quitOk ? "  ✔ app quit cleanly" : "  ✖ app had to be killed");
  if (vscode) {
    const left = Number(execFileSync("powershell", ["-NoProfile", "-Command", `@(Get-CimInstance Win32_Process -Filter "Name = 'Code.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(vscode.profileDir)}*' }).Count`], { windowsHide: true }).toString().trim());
    const clean = left === 0 && !fs.existsSync(vscode.profileDir);
    if (!clean) failed = true;
    console.log(clean ? "  ✔ the dedicated test VS Code closed, and its throwaway profile was removed" : `  ✖ the dedicated test VS Code left ${left} process(es) or its profile behind`);
  }
  const realOk = realBridgeChanged === 0 && fileState(REAL_BRIDGE_FILE) === realBridgeBefore;
  if (!realOk) failed = true;
  console.log(realOk ? "  ✔ your real ~/.code-hero/bridge.json is unchanged after the run" : "  ✖ your real ~/.code-hero/bridge.json changed during the run");
}
process.exit(failed ? 1 : 0);
