// End-to-end with REAL VS Code and the Kiritan extension, plus the real Kiritan window (fake AI).
// Bridge isolation (2026-11-29): the suite starts a DEDICATED VS Code instance (the extension loaded from source, one
// test workspace) that finds the test app through the test's own bridge file. Your normal VS Code is never asked to
// open anything, and can't find the test app.
// Portable isolation (M2, 2026-11-30): that instance is the PORTABLE copy in mentor/tools/vscode-test
// (npm run setup:vscode-test), with its own argv.json, profile, extensions and home in a per-run temp folder
// (tests/e2e/vscode-instance.mjs). Before, it was your installed VS Code, which wrote your real ~/.vscode/argv.json.
// This suite also watches your NORMAL VS Code and Windows, metadata only (tests/e2e/normal-vscode.mjs): any change to
// ~/.vscode, a fixture-named Recent item or a jump list fails the run; nothing is ever restored.
// The workspace is a throwaway folder in lessons/phase-1-javascript/, so VS Code's checker uses the lessons' jsconfig.
// Run: node tests/e2e/vscode.e2e.mjs   (close Kiritan first)

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { launchApp, check, ROOT, MENTOR, bridgeStats, fileState, REAL_BRIDGE_FILE } from "./cdp.mjs";
import { startTestVSCode } from "./vscode-instance.mjs";
import { snapshotNormalVSCode, compareNormalVSCode, watchNormalVSCode, normalVSCodeProcesses } from "./normal-vscode.mjs";
import { startFakeOllama } from "../helpers/fake-ollama.js";
import { HELLO_WITH_PRINT } from "../helpers/incident.js";

const MARKER = `KIRITAN-E2E-MARKER-${crypto.randomBytes(6).toString("hex")}`; // checked with includes(), never printed
const fixtureName = `_e2e-vscode-${Date.now().toString(36)}`;
// The Recent shortcuts this run could create (its files and its folder). Your other Recent items are never listed.
const fixturePattern = new RegExp(`^(hello\\.js|other\\.js|jsconfig\\.json|${fixtureName})\\.lnk$`, "i");
const fixtureDir = path.join(ROOT, "lessons", "phase-1-javascript", fixtureName);
const hello = path.join(fixtureDir, "hello.js");
const other = path.join(fixtureDir, "other.js");
// M2 Step 2: a secret file in the workspace. Opening it must clear the active file in Kiritan; its content never leaves.
const envFile = path.join(fixtureDir, ".env");
const ENV_MARKER = `KIRITAN-E2E-ENV-${crypto.randomBytes(6).toString("hex")}`; // checked with includes(), never printed
fs.rmSync(fixtureDir, { recursive: true, force: true });
fs.mkdirSync(fixtureDir, { recursive: true });
fs.writeFileSync(hello, `// ${MARKER}\n${HELLO_WITH_PRINT}`);
fs.writeFileSync(other, `// ${MARKER} (the other file)\nconst other = 1;\n`);
fs.writeFileSync(envFile, `GREETING=${ENV_MARKER}\n`);
// The dedicated instance opens ONLY this folder, so the lessons' jsconfig (type checking on, Node's globals only, which
// is what makes `print` an error) must be inside it. Measured 2026-11-29: without this copy, no problem was reported.
fs.copyFileSync(path.join(ROOT, "lessons", "phase-1-javascript", "jsconfig.json"), path.join(fixtureDir, "jsconfig.json"));
const out = path.join(MENTOR, "bench", "results");
fs.mkdirSync(out, { recursive: true });
const norm = (p) => path.resolve(p).toLowerCase(); // VS Code reports "c:\..." where Node says "C:\..."
const insideFixture = (p) => typeof p === "string" && norm(p).startsWith(`${norm(fixtureDir)}${path.sep}`);

// Your NORMAL VS Code and Windows, before anything starts: metadata only, plus change notifications during the run.
const normalProcesses = normalVSCodeProcesses();
const normalBefore = snapshotNormalVSCode({ fixturePattern });
const normalWatch = watchNormalVSCode({ fixturePattern });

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
  // Protocol 2 (M2 Step 2): only a window that GAINED focus is used, and a window started by a background process often
  // never gets the operating system's focus. So this test instance is told to count as focused when it connects (the
  // extension honours KIRITAN_TEST_FOCUS only together with KIRITAN_BRIDGE_FILE; your normal VS Code has neither). The
  // launcher passes the variable through like any other non-VS-Code variable. Real two-window focus: unit and bridge
  // tests, plus the manual checklist in docs/m2-baseline.md.
  process.env.KIRITAN_TEST_FOCUS = "assume-focused";
  vscode = await startTestVSCode({ workspace: fixtureDir, files: [other], bridgeFile: app.bridgeFile });
  check(fs.existsSync(vscode.argvFile), `isolation confirmed at runtime: the portable test VS Code created argv.json in this run's own folder (${path.relative(vscode.profileDir, vscode.argvFile)})`);
  // Start-up is when VS Code writes argv.json: if your real ~/.vscode changed, stop here (the instance is closed below).
  const argvAfterStart = snapshotNormalVSCode({ fixturePattern }).argv;
  check(JSON.stringify(argvAfterStart) === JSON.stringify(normalBefore.argv) && normalWatch.events.dotVSCode.length === 0,
    `right after start-up: your real ~/.vscode/argv.json has the same size and modified time, and nothing in ~/.vscode changed (${normalWatch.events.dotVSCode.length} change notifications)`);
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

  // M2 Step 2: opening a secret file clears the active file at once; its content never reaches Kiritan or the AI.
  const chatCount = () => fake.requests.filter((r) => r.path === "/api/chat").length;
  const opened = Date.now();
  vscode.open(envFile);
  await waitFor(".env cleared the active file", `ui.editor && ui.editor.file === null && ui.editor.state === "unshared"`, 15000);
  check(true, `opening .env made Kiritan forget the active file (state "unshared"), ${Date.now() - opened} ms after the open command (this includes VS Code opening the file)`);
  check(!(await evaluate(`JSON.stringify(ui.editor)`)).includes(ENV_MARKER), "the .env content never reached Kiritan's window");
  const chatsBefore = chatCount();
  await evaluate(`window.mentor.ask("What does this file do?")`);
  for (let i = 0; i < 200 && chatCount() === chatsBefore; i++) await new Promise((r) => setTimeout(r, 100));
  const askPrompt = JSON.stringify(fake.requests.filter((r) => r.path === "/api/chat").at(-1)?.body ?? null);
  check(chatCount() > chatsBefore && !askPrompt.includes(ENV_MARKER) && !askPrompt.includes(MARKER), "a question asked now attaches neither the .env content nor the previous file (hello.js)");

  // Bridge isolation, checked at the bridge itself (counted at its first line, before any check). Paths only.
  const stats = await bridgeStats(app.bridgeFile);
  const contexts = stats.contexts;
  // State-only contexts (protocol 2: "unshared", "none") carry no file; their workspace must still be the fixture.
  const foreign = contexts.filter((c) => (c.file !== null && !insideFixture(c.file)) || c.workspaceFolders.length !== 1 || norm(c.workspaceFolders[0]) !== norm(fixtureDir));
  check(contexts.filter((c) => c.file !== null).length >= 2 && foreign.length === 0, `all ${contexts.length} contexts came from the test workspace; ${foreign.length} from anywhere else (no unrelated workspace or editor content)`);
  check(contexts.length > 0 && contexts.every((c) => c.protocol === 2), `every context used protocol 2 (the 0.5.0 extension, loaded from source): ${JSON.stringify(contexts.map((c) => c.state))}`);
  check(contexts.some((c) => c.state === "unshared" && c.file === null) && !contexts.some((c) => /\.env$/i.test(c.file ?? "")), "the .env arrived as 'unshared' with no path; no context ever named the .env");
  check((stats.byRoute["/focus"] ?? 0) >= 1, `the window reported its focus (${stats.byRoute["/focus"] ?? 0} focus message(s))`);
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

  // Your normal VS Code and Windows after the run: metadata before/after + every change notification during it.
  const { events, problems } = normalWatch.stop();
  const diffs = compareNormalVSCode(normalBefore, snapshotNormalVSCode({ fixturePattern }));
  const report = (ok, message, details = []) => {
    if (!ok) failed = true;
    console.log(`  ${ok ? "✔" : "✖"} ${message}`);
    for (const d of details.slice(0, 10)) console.log(`      ${d}`);
  };
  const detail = (key) => [...(diffs[key]?.removed ?? []).map((r) => `- ${r}`), ...(diffs[key]?.added ?? []).map((a) => `+ ${a}`), ...(events[key] ?? []).map((e) => `event: ${e}`)];
  report(!diffs.argv && events.dotVSCode.length === 0, "your real ~/.vscode/argv.json: same size and modified time before and after (content never read)", detail("argv"));
  report(!diffs.dotVSCode && events.dotVSCode.length === 0, `nothing in your ~/.vscode changed (${events.dotVSCode.length} change notifications during the run)`, detail("dotVSCode"));
  report(!diffs.extensions, "your installed extensions (~/.vscode/extensions): same names, sizes and times", detail("extensions"));
  report(!diffs.recentFixture && events.recentFixture.length === 0, "no Recent shortcut for the test fixture appeared (your other Recent items aren't listed)", detail("recentFixture"));
  report(!diffs.jumpLists && events.jumpLists.length === 0, "no jump-list file changed during the run", detail("jumpLists"));
  report(problems.length === 0, "every watcher was running for the whole test", problems);
  if (!diffs.profile) report(true, "your profile (%APPDATA%\\Code, top level): same names, sizes and times");
  else if (normalProcesses > 0) console.log(`  ⓘ observation, not attributable: ${diffs.profile.added.length + diffs.profile.removed.length} top-level entries of %APPDATA%\\Code differ, but your normal VS Code (${normalProcesses} processes) was running and writes there itself: ${[...new Set([...diffs.profile.added, ...diffs.profile.removed].map((l) => l.split(" ")[0]))].join(", ")}`);
  else report(false, "your profile (%APPDATA%\\Code) changed while your normal VS Code was NOT running", detail("profile"));
}
process.exit(failed ? 1 : 0);
