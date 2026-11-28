// End-to-end for Phase 4.5 "Code with me" in the real window (fake Groq, fake Ollama, no VS Code):
//   projects/: 🔧 Fix my code → a proposal with a diff and real checks → Accept writes it → Undo restores it
//   lessons/:  Fix → "hint first or write it?" → Write it anyway → proposal checked by running it → Reject
// It works in throwaway folders and deletes them afterwards.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { launchApp, check, personalWindowState, ROOT, MENTOR } from "./cdp.mjs";
import { startFakeOllama } from "../helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "../helpers/fake-groq.js";

const out = path.join(MENTOR, "bench", "results");
const projectDir = path.join(ROOT, "projects", "_e2e-code");
const lessonDir = path.join(ROOT, "lessons", "phase-1-javascript", "_e2e-code");
const projectFile = path.join(projectDir, "math.js");
const lessonFile = path.join(lessonDir, "hello.js");
const BUGGY = "function add(a, b) {\n  return a - b;\n}\n\nmodule.exports = { add };\n";
const FIXED = "function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-code-e2e-"));
const envFile = path.join(tmp, ".env");
fs.writeFileSync(envFile, `GROQ_API_KEY=${FAKE_KEY}\n`);
for (const dir of [projectDir, lessonDir]) fs.rmSync(dir, { recursive: true, force: true });

const ollama = await startFakeOllama();
const groq = await startFakeGroq();
const groqChats = () => groq.requests.filter((r) => r.path.endsWith("/chat/completions")).length;
const localChats = () => ollama.requests.filter((r) => r.path === "/api/chat").length;
// Reviews get a normal review; Code-with-me requests get complete files.
// M1 Step 3: all of this is your code, so the LOCAL model (fake Ollama) answers; Groq is set up but must get nothing.
ollama.respond = (body) => {
  const prompt = body.messages.at(-1).content;
  if (!/Answer in exactly this format:\nPLAN:/.test(prompt)) return "GOOD: ok.\nFIX: Line 2: check the operator.\nHINT: Look at line 2.\nTEST IT: add(2, 3).\nSAY: Look at line 2.";
  if (prompt.includes("_e2e-code/hello.js")) return "PLAN: print isn't JavaScript, so I used console.log.\nFILE: lessons/phase-1-javascript/_e2e-code/hello.js\n```js\nconsole.log(\"Hello, CODE_HERO!\");\n```\nSAY: Now it prints.";
  // M0 Step 2: like a real AI, it copies the placeholder it was given back into the code.
  if (prompt.includes("_e2e-code/keys.js")) {
    const placeholder = prompt.match(/⟦REDACTED:groq-key#\d+⟧/)?.[0] ?? "(no placeholder?)";
    return `PLAN: A clearer start message.\nFILE: projects/_e2e-code/keys.js\n\`\`\`js\nconst key = "${placeholder}";\nconsole.log("server started");\n\`\`\`\nSAY: Clearer message.`;
  }
  return `PLAN: add used minus, so I changed it to plus.\nFILE: projects/_e2e-code/math.js\n\`\`\`js\n${FIXED}\`\`\`\nSAY: add adds now.`;
};
const personalBefore = personalWindowState(); // your window settings, to prove the run never touches them
const app = await launchApp({
  env: { MENTOR_OLLAMA_URL: ollama.url, MENTOR_GROQ_URL: groq.url, MENTOR_ENV_FILE: envFile, MENTOR_NO_BRIDGE: "1" },
  port: 9249,
});
const { evaluate, waitFor } = app;
const text = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ""`);
const click = (sel) => evaluate(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) throw new Error("missing ${sel}"); b.click(); return true; })()`);
let failed = false;

try {
  console.log("Code e2e (Phase 4.5: Code with me in the window; fake Groq, fake Ollama, no VS Code)");
  await waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 30000);
  // M1 Step 0, finding 5: the test window uses its own window file and web storage, never your saved settings.
  // (460 is the default width; Windows adds a few pixels of invisible border, so this laptop reports 464.)
  const fresh = await evaluate(`({ width: window.outerWidth, collapsed: localStorage.getItem("collapsed"), codeRow: localStorage.getItem("codeRow") })`);
  check(Math.abs(fresh.width - 460) <= 8 && fresh.collapsed === null && fresh.codeRow === null,
    `the test window starts from defaults (460 px wide, empty web storage), not your saved window settings: ${JSON.stringify(fresh)}`);
  // Start with the panel open (still a useful guard), and record anything that collapses it during the test
  // (with where it came from).
  await evaluate(`(() => {
    document.body.classList.remove("collapsed");
    try { localStorage.setItem("collapsed", "0"); } catch {}
    window.__collapses = [];
    new MutationObserver(() => {
      if (document.body.classList.contains("collapsed")) window.__collapses.push(new Error().stack);
    }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    const original = DOMTokenList.prototype.toggle;
    DOMTokenList.prototype.toggle = function (name, ...rest) {
      if (name === "collapsed") window.__collapses.push("toggle: " + new Error().stack);
      return original.call(this, name, ...rest);
    };
    return true;
  })()`);

  // ---- projects/: fix → proposal → accept → undo ----
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(projectFile, BUGGY);
  await waitFor("auto review of the saved file", `/math\\.js/.test(document.getElementById("review-title").textContent) && !document.getElementById("btn-stop").offsetParent`, 20000);
  // The row remembers whether it was open last time, so only click when it's closed.
  await evaluate(`document.getElementById("code-row").classList.contains("hidden") && document.getElementById("btn-code").click()`);
  check(await evaluate(`!document.getElementById("code-row").classList.contains("hidden") && document.getElementById("btn-code").classList.contains("on")`), "✍ Code opens the Code-with-me row");
  await click("#btn-code-fix");
  await waitFor("proposal", `!document.getElementById("proposal-panel").classList.contains("hidden") && /Proposed change/.test(document.getElementById("proposal-panel").textContent)`, 15000);
  const panel = await text("#proposal-panel");
  check(/math\.js · \+1 −1/.test(panel), `the proposal says what changes: "${panel.slice(0, 60)}..."`);
  check(await evaluate(`[...document.querySelectorAll("#proposal-panel .diff .del")].some((d) => d.textContent.includes("a - b")) && [...document.querySelectorAll("#proposal-panel .diff .add")].some((d) => d.textContent.includes("a + b"))`), "the diff shows the removed and the added line");
  check(/Syntax checked \(not run\)/.test(panel), "the real check is shown (project code is never run automatically)");
  check(fs.readFileSync(projectFile, "utf8") === BUGGY, "nothing changed on disk before Accept");
  check(await evaluate(`(() => {
    const b = document.getElementById("btn-accept").getBoundingClientRect();
    const c = document.getElementById("content").getBoundingClientRect();
    return b.top >= c.top && b.bottom <= c.bottom;
  })()`), "the Accept button is on screen without scrolling");
  check((await text("#review-model")) === "gemma3:4b" && groqChats() === 0, `the local model wrote it, Groq got nothing (M1 Step 3; was: "Groq wrote it"): "${await text("#review-model")}"`);
  await app.screenshot(path.join(out, "e2e-code-proposal.png"));

  await click("#btn-accept");
  await waitFor("applied", `/applied/.test(document.querySelector("#proposal-panel .p-status").textContent)`, 5000);
  check(fs.readFileSync(projectFile, "utf8") === FIXED, "Accept wrote the fixed file");
  await sleep(4000); // the save triggers Kiritan's auto review; let it finish before undoing
  await waitFor("undo button", `document.getElementById("btn-undo")`, 10000);
  await click("#btn-undo");
  await waitFor("undone", `/undone/.test(document.querySelector("#proposal-panel .p-status").textContent)`, 5000);
  check(fs.readFileSync(projectFile, "utf8") === BUGGY, "Undo put the file back");

  // ---- M0 Step 2: a hard-coded key → warning, blocked proposal, "Move it to .env" ----
  const secretFile = path.join(projectDir, "keys.js");
  const fakeSecret = ["gsk", `${"E2E".repeat(4)}abcdefghijklmnopqrstuvwxyz0123456789`].join("_"); // built at runtime
  fs.writeFileSync(secretFile, `const key = "${fakeSecret}";\nconsole.log("start");\n`);
  await waitFor("review of keys.js", `/keys\\.js/.test(document.getElementById("review-title").textContent) && !document.getElementById("btn-stop").offsetParent`, 20000);
  check(/🔑 Line 1 has a Groq API key in the code/.test(await text("#fact-notes")), "the review warns about the hard-coded key (found by code, not the AI)");
  check(!(await text("#fact-notes")).includes("🛡 Fact check: 🔑"), "privacy notes aren't labeled as fact checks");
  await click("#btn-code-fix");
  await waitFor("blocked proposal", `/🔑 blocked/.test(document.getElementById("proposal-panel").textContent)`, 15000);
  const blockedPanel = await text("#proposal-panel");
  check(await evaluate(`!document.getElementById("btn-accept") && Boolean(document.getElementById("btn-move-env"))`), "a blocked proposal has NO Accept button (not even 'anyway'), only 🔑 Move it to .env");
  check(/placeholder for a secret the AI never saw/.test(blockedPanel), "it explains why it's blocked");
  await waitFor("panel scrolled into view", `(() => {
    const b = document.getElementById("btn-move-env").getBoundingClientRect();
    const c = document.getElementById("content").getBoundingClientRect();
    return b.top >= c.top && b.bottom <= c.bottom;
  })()`, 3000).catch(() => {});
  check(await evaluate(`(() => {
    const b = document.getElementById("btn-move-env").getBoundingClientRect();
    const c = document.getElementById("content").getBoundingClientRect();
    return b.top >= c.top && b.bottom <= c.bottom;
  })()`), "the 🔑 Move it to .env button is on screen without scrolling");
  check(!blockedPanel.includes(fakeSecret), "the diff never shows the real key");
  check(!ollama.requests.some((r) => JSON.stringify(r.body).includes(fakeSecret)) && !groq.requests.some((r) => JSON.stringify(r.body).includes(fakeSecret)), "the AI never received the key, only a placeholder (local model and Groq both checked)");
  await app.screenshot(path.join(out, "e2e-code-blocked.png"));
  await click("#btn-move-env");
  await waitFor("moved proposal", `/process\\.env\\.GROQ_API_KEY/.test(document.getElementById("proposal-panel").textContent) && Boolean(document.getElementById("btn-accept"))`, 15000);
  check(/\.env\.example/.test(await text("#proposal-panel")), "the new proposal adds the name to .env.example");
  await app.screenshot(path.join(out, "e2e-code-moved.png"));
  await click("#btn-accept");
  await waitFor("applied", `/applied/.test(document.querySelector("#proposal-panel .p-status").textContent)`, 5000);
  check(fs.readFileSync(secretFile, "utf8") === 'const key = process.env.GROQ_API_KEY;\nconsole.log("server started");\n', "Accept wrote process.env.GROQ_API_KEY (no secret in the code)");
  check(fs.readFileSync(path.join(projectDir, ".env.example"), "utf8") === "GROQ_API_KEY=your-key-here\n", ".env.example has a fake value only");
  check(!fs.existsSync(path.join(projectDir, ".env")), "Kiritan never writes .env (you type the real value yourself)");

  // ---- lessons/: she asks first ----
  const chatsBefore = localChats();
  fs.mkdirSync(lessonDir, { recursive: true });
  fs.writeFileSync(lessonFile, 'print("Hello, CODE_HERO!");\n');
  await waitFor("lesson review", `/_e2e-code\\/hello\\.js/.test(document.getElementById("review-title").textContent) && !document.getElementById("btn-stop").offsetParent`, 20000);
  const reviewChats = localChats();
  await click("#btn-code-fix");
  await waitFor("gate", `/hint first, or should I write it/.test(document.getElementById("proposal-panel").textContent)`, 5000);
  check(localChats() === reviewChats && groqChats() === 0, "in lessons/ she asks first, before any AI call");
  await waitFor("card scrolled into view", `(() => {
    const r = document.getElementById("proposal-panel").getBoundingClientRect();
    const c = document.getElementById("content").getBoundingClientRect();
    return r.top >= c.top - 1 && r.bottom <= c.bottom + 1;
  })()`, 3000).catch(() => {});
  const visible = await evaluate(`(() => {
    const r = document.getElementById("proposal-panel").getBoundingClientRect();
    const c = document.getElementById("content").getBoundingClientRect();
    return { collapsed: document.body.classList.contains("collapsed"), panelHeight: document.getElementById("panel").getBoundingClientRect().height,
      gateHeight: Math.round(r.height), insideVisibleArea: r.top >= c.top - 1 && r.bottom <= c.bottom + 1 };
  })()`);
  const collapses = await evaluate("window.__collapses");
  if (collapses.length) console.log(`  (something collapsed the panel:\n${collapses.join("\n---\n")})`);
  check(!visible.collapsed && visible.panelHeight > 300 && visible.gateHeight > 40 && visible.insideVisibleArea, `the question card is really on screen (not scrolled away): ${JSON.stringify(visible)}`);
  await app.screenshot(path.join(out, "e2e-code-gate.png"));
  await evaluate(`[...document.querySelectorAll("#proposal-panel button")].find((b) => b.textContent.includes("Write it anyway")).click()`);
  await waitFor("lesson proposal", `/Proposed change · hello\\.js/.test(document.getElementById("proposal-panel").textContent)`, 15000);
  check(/ran with no errors/.test(await text("#proposal-panel")), "the lesson fix was checked by really running it");
  await click("#btn-reject");
  await waitFor("rejected", `/rejected/.test(document.querySelector("#proposal-panel .p-status").textContent)`, 5000);
  check(fs.readFileSync(lessonFile, "utf8").startsWith("print("), "Reject changed nothing");
  check(chatsBefore >= 2 && groqChats() === 0, "reviews and code requests went to the local model, and Groq received nothing (M1 Step 3; was: 'went to Groq')");

  check(app.pageErrors.length === 0, `no errors in the window${app.pageErrors.length ? `: ${app.pageErrors.join(" | ")}` : ""}`);
} catch (err) {
  failed = true;
  console.error(`\n${err.message}`);
  await app.screenshot(path.join(out, "e2e-code-failure.png")).catch(() => {});
  console.error(`  status: ${await text("#status").catch(() => "?")}`);
} finally {
  await app.quit();
  await groq.close();
  await ollama.close();
  for (const dir of [projectDir, lessonDir, tmp]) fs.rmSync(dir, { recursive: true, force: true });
}
// ...and after the run (window closed), your personal window settings are byte-for-byte what they were before.
if (!failed) {
  try {
    check(personalWindowState() === personalBefore, "your personal window settings (cache/window.json and the window's localStorage) are unchanged");
  } catch (err) {
    failed = true;
    console.error(`\n${err.message}`);
  }
}

console.log(failed ? "\nCode e2e FAILED" : "\nCode e2e passed");
process.exit(failed ? 1 : 0);
