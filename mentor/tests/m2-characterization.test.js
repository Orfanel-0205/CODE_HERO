// M2 Step 0: characterization tests. They pinned how Kiritan handled context at tag m1, before M2 changed it.
//
// Three kinds of tests (see docs/m2-plan.md, "Findings"):
//   CHARACTERIZATION Pn (changes in Step N): behavior that M2 still has to change ON PURPOSE.
//   M2 Step N (Pn, fixed): a former CHARACTERIZATION test, rewritten in the step that changed the behavior (each one
//     is listed in m2-baseline.md, "Changed checks"). Most have a control, so they can't pass by accident.
//   KEEP: behavior M2 must NOT change.
// Everything goes through the real bridge (the exact requests the VS Code extension sends) or core's own methods,
// with the fake Ollama and the network guard (npm test). No Groq key, no quota.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { startBridge } from "../bridge.js";
import { verifyFile } from "../verify.js";
import { Teacher } from "../teaching.js";
import { GitCoach } from "../gitcoach.js";
import { Planner } from "../planner.js";
import { startFakeOllama, lastUserMessage } from "./helpers/fake-ollama.js";
import { makeMentor, waitFor } from "./helpers/mentor-setup.js";

let fake;
test.before(async () => { fake = await startFakeOllama(); });
test.after(async () => { await fake.close(); });

function call(bridge, route, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: "127.0.0.1", port: bridge.port, path: route, method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": data.length, Authorization: `Bearer ${bridge.token}` },
    }, (res) => {
      let text = "";
      res.on("data", (c) => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on("error", reject);
    req.end(data);
  });
}

async function setup(t, overrides = {}) {
  const runs = []; // every lesson check (verifyFile) Kiritan starts, in order
  const countingVerify = (file, options) => { runs.push(file); return verifyFile(file, options); };
  const ctx = await makeMentor(t, fake, overrides, { verifyFile: countingVerify });
  const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-m2c-"));
  const bridge = await startBridge(ctx.mentor, { file: path.join(bridgeDir, "bridge.json") });
  t.after(async () => {
    await bridge.close();
    fs.rmSync(bridgeDir, { recursive: true, force: true });
  });
  const outsideDir = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-outside-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  };
  const chats = () => fake.requests.filter((r) => r.path === "/api/chat");
  const lastPrompt = () => lastUserMessage(chats().at(-1).body);
  const askAndWait = async (question, options) => {
    const before = ctx.done().length;
    ctx.mentor.ask(question, options);
    await waitFor(() => ctx.done().length === before + 1, 15000, "the answer");
    return ctx.done().at(-1);
  };
  return { ...ctx, bridge, post: (route, body) => call(bridge, route, body), runs, outsideDir, chats, lastPrompt, askAndWait };
}

const MINUTE = 60 * 1000;

// ---------------- Editor freshness ----------------

test("M2 Step 1 (P1, fixed): after VS Code goes silent, its file, unsaved content and selection are no longer used", async (t) => {
  const { mentor, post, write, lastPrompt, askAndWait } = await setup(t);
  const file = write("lessons/a/app.js", "const saved = 1;\n");
  const res = await post("/context", { file, language: "javascript", dirty: true, content: "const UNSAVED_MARKER = 2;\n", selection: { startLine: 1, endLine: 1, text: "const UNSAVED_MARKER = 2;" } });
  assert.equal(res.status, 200);
  assert.equal(mentor.activeEditor()?.file, file, "(control: while connected, it's the active file)");
  mentor.editorConnected = false; // silence, exactly as after 60 s without a request
  assert.equal(mentor.activeEditor(), null, "a silent window's editor is not used");
  await askAndWait("what does this do?");
  assert.doesNotMatch(lastPrompt(), /UNSAVED_MARKER/, "its unsaved content isn't attached");
  assert.doesNotMatch(lastPrompt(), /the file I have open in VS Code/);
  assert.equal(new GitCoach(mentor).folder(), null, "the Commit coach doesn't use its folder either (nothing was saved this session)");
});

test("M2 Step 1 (P2, fixed): a file you are still on stays the active file while VS Code is connected, however long since its last edit", async (t) => {
  const { mentor, post, write, lastPrompt, askAndWait } = await setup(t);
  write("lessons/b/other.js", "const OTHER_FILE_MARKER = 1;\n");
  const file = write("lessons/a/app.js", "const STILL_OPEN = 1;\n");
  const old = new Date(Date.now() - 10 * MINUTE);
  fs.utimesSync(file, old, old); // other.js is the newest file on disk
  await post("/context", { file, content: "const STILL_OPEN = 1;\n" });
  mentor.editor.updatedAt = Date.now() - 31 * MINUTE; // its last change was 31 minutes ago; requests keep it connected
  assert.equal(mentor.editorConnected, true, "VS Code is still connected");
  assert.equal(mentor.activeEditor()?.file, file, "still the active file: there's no 30-minute guess any more");
  await askAndWait("what does this do?");
  assert.match(lastPrompt(), /the file I have open in VS Code \(lessons\/a\/app\.js\)/);
  assert.doesNotMatch(lastPrompt(), /OTHER_FILE_MARKER/, "never the newest file on disk");
});

test("M2 Step 1 (P4): a half-protocol message (seq or session without protocol 2) is refused; the old extension still goes by arrival order until Step 2", async (t) => {
  const { mentor, post, write } = await setup(t);
  const a = write("projects/x/a.js", "1;\n");
  const b = write("projects/x/b.js", "2;\n");
  const refused = await post("/context", { seq: 42, session: "0123456789abcdef0123456789abcdef", file: a, content: "1;\n" });
  assert.equal(refused.status, 400, "seq and session only count with protocol: 2 (the real ordering tests: workcontext tests)");
  assert.equal(mentor.activeEditor(), null, "nothing changed");
  await post("/context", { file: a, content: "1;\n" });
  await post("/context", { file: b, content: "2;\n" });
  assert.equal(mentor.activeEditor().file, b, "the old extension (no seq): the last arrival wins, as before");
  assert.equal("seq" in mentor.editor, false);
});

test("CHARACTERIZATION P15 (legacy only; changes when the extension sends sessions in Step 2): two old-extension windows aren't told apart, the active file flips to whichever sent last", async (t) => {
  const { mentor, post, write } = await setup(t);
  const a = write("projects/ws-a/a.js", "1;\n");
  const b = write("projects/ws-b/b.js", "2;\n");
  await post("/context", { file: a, content: "1;\n", workspaceFolders: [path.dirname(a)] });
  await post("/context", { file: b, content: "2;\n", workspaceFolders: [path.dirname(b)] });
  assert.equal(mentor.activeEditor().file, b);
  await post("/context", { file: a, content: "1;\n", workspaceFolders: [path.dirname(a)] });
  assert.equal(mentor.activeEditor().file, a, "flips back: nothing identifies the window");
});

test("CHARACTERIZATION P14 (legacy only; protocol 2 says 'deleted' since Step 1, the extension sends it in Step 2): the old extension can't say a file was deleted", async (t) => {
  const { mentor, post, root } = await setup(t);
  const gone = path.join(root, "projects", "gone", "deleted.js"); // never created on disk
  assert.equal((await post("/context", { file: gone, content: "const STILL_IN_TAB = 1;\n" })).status, 200);
  assert.equal(fs.existsSync(gone), false);
  assert.equal(mentor.activeEditor().file, gone);
  assert.equal(mentor.codeFor(gone), "const STILL_IN_TAB = 1;\n");
  assert.equal(mentor.editor.exists, null, "unknown: the old extension doesn't say (Kiritan doesn't guess from the disk)");
});

// ---------------- Input checks in core ----------------

test("M2 Step 1 (P5, fixed): the bridge refuses a .env (or any secret file) and a relative path, and nothing changes", async (t) => {
  const { mentor, post, write, root } = await setup(t);
  const app = write("projects/shop/app.js", "1;\n");
  assert.equal((await post("/context", { file: app, content: "1;\n" })).status, 200, "(control: a normal file is accepted)");
  const env = path.join(root, "projects", "shop", ".env");
  assert.equal((await post("/context", { file: env, content: "GREETING=hi\n" })).status, 400, "a .env is refused, even through the bridge");
  assert.equal(mentor.activeEditor().file, app, "nothing changed: the previous file is still the active one");
  assert.equal(mentor.activeEditor().content, "1;\n", "and the .env's content was never stored");
  assert.equal((await post("/context", { file: "relative.js", content: "x" })).status, 400, "a relative path is refused");
  assert.equal(mentor.activeEditor().file, app);
});

test("M2 Step 1 (P6, fixed): a file outside CODE_HERO is never read from disk; one too big to send has no content at all", async (t) => {
  const { mentor, post, outsideDir } = await setup(t, { maxFileKB: 1 });
  const dir = outsideDir();
  const big = path.join(dir, "big.js");
  fs.writeFileSync(big, "// x\n".repeat(600)); // 3,000 bytes, over the 1 KB limit
  await post("/context", { file: big, content: fs.readFileSync(big, "utf8") });
  assert.equal(mentor.activeEditor().content, null, "too big, so the content was dropped");
  assert.throws(() => mentor.codeFor(big), /only reads files inside CODE_HERO/, "and it isn't read from disk instead");
  const small = path.join(dir, "small.js");
  fs.writeFileSync(small, "1;\n");
  await post("/context", { file: small, content: "1;\n" });
  assert.equal(mentor.codeFor(small), "1;\n", "(control: content VS Code sends is used)");
});

// ---------------- Terminal ----------------

test("M2 Step 1 (P7, D2): a typed question attaches only a FAILED run from the active window's own workspace", async (t) => {
  const { post, write, root, lastPrompt, askAndWait } = await setup(t);
  const file = write("projects/ws-a/app.js", "const A = 1;\n");
  await post("/context", { file, content: "const A = 1;\n", workspaceFolders: [path.dirname(file)] });
  await post("/terminal", { commandLine: "node other.js", cwd: path.join(root, "projects", "ws-b"), exitCode: 1, output: "OTHER_WORKSPACE_OUTPUT failed" });
  await askAndWait("explain my code");
  assert.doesNotMatch(lastPrompt(), /OTHER_WORKSPACE_OUTPUT|My last terminal command/, "another project's run is not attached");
  await post("/terminal", { commandLine: "node app.js", cwd: path.dirname(file), exitCode: 0, output: "SUCCESS_OUTPUT ran fine" });
  await askAndWait("explain my code");
  assert.doesNotMatch(lastPrompt(), /SUCCESS_OUTPUT|My last terminal command/, "a run that succeeded is not attached");
  await post("/terminal", { commandLine: "node app.js", cwd: path.dirname(file), exitCode: 1, output: "SAME_WORKSPACE_FAILURE" });
  await askAndWait("explain my code");
  assert.match(lastPrompt(), /My last terminal command: `node app\.js` \(exit code 1\)/, "(control: a failed run from this workspace is attached)");
  assert.match(lastPrompt(), /SAME_WORKSPACE_FAILURE/);
});

test("M2 Steps 1 + 3 (P8, fixed, D2): Debug uses only a failed run from the last 10 minutes, paired with the file ITS error points to", async (t) => {
  const { mentor, post, write, root } = await setup(t);
  const teacher = new Teacher(mentor);
  mentor.state.autoReview = false; // so the failed run isn't explained right away (not what this test is about)
  const active = write("lessons/a/app.js", 'console.log("runs fine");\n');
  const other = write("lessons/b/other.js", "const a = 1;\nconst b = 2;\nNEW_ERROR_MARKER;\n");
  await post("/context", { file: active, content: 'console.log("runs fine");\n', workspaceFolders: [path.join(root, "lessons")] });
  await post("/terminal", { commandLine: "node other.js", cwd: path.join(root, "lessons", "b"), exitCode: 1, output: "other.js:3\nReferenceError: OLD_ERROR_MARKER is not defined\n    at other.js:3:1" });
  mentor.lastTerminal.at = Date.now() - 2 * 60 * MINUTE; // two hours ago
  assert.equal(mentor.terminalFacts(), "", "typed questions don't use it");
  await teacher.startDebug();
  assert.notEqual(teacher.state.mode, "debug", "and neither does Debug: there's no recent error to debug");
  await post("/terminal", { commandLine: "node other.js", cwd: path.join(root, "lessons", "b"), exitCode: 1, output: "other.js:3\nReferenceError: NEW_ERROR_MARKER is not defined\n    at other.js:3:1" });
  await teacher.startDebug();
  assert.equal(teacher.state.mode, "debug", "(control: a fresh failed run from this workspace is used)");
  assert.equal(teacher.state.debug.source, "terminal");
  assert.match(teacher.state.debug.error.message, /NEW_ERROR_MARKER/);
  assert.equal(teacher.state.debug.file, other, "M2 Step 3: paired with other.js, the file the error points to (never the unrelated open app.js)");
  assert.notEqual(teacher.state.debug.file, active);
});

// ---------------- Which file, without VS Code ----------------

test("M2 Step 1 (P9, fixed, D1): without VS Code and with nothing saved this session, a question attaches no file (never the newest on disk)", async (t) => {
  const { mentor, write, lastPrompt, askAndWait } = await setup(t);
  const mine = write("lessons/01/mine.js", "const MINE_MARKER = 1;\n");
  write("lessons/_e2e-vscode-test/hello.js", "const LEFTOVER_MARKER = 1;\n");
  const old = new Date(Date.now() - 10 * MINUTE);
  fs.utimesSync(mine, old, old);
  assert.equal(mentor.state.lastFile, null, "nothing was saved this session");
  assert.equal(mentor.activeEditor(), null, "VS Code never connected");
  await askAndWait("why does it fail?");
  assert.doesNotMatch(lastPrompt(), /LEFTOVER_MARKER|MINE_MARKER|the file I/, "no file is attached: no guess from file dates");
  mentor.state.lastFile = mine; // a save this session (the file watcher does this for real)
  await askAndWait("why does it fail?");
  assert.match(lastPrompt(), /the file I saved most recently \(lessons\/01\/mine\.js\)/, "(control: the file saved this session is used)");
  assert.match(lastPrompt(), /MINE_MARKER/);
});

// ---------------- Preview ----------------

test("CHARACTERIZATION P10 (changes in Step 4): the preview says 'with your open file' when there is no file, and never mentions terminal output", async (t) => {
  const { mentor, write } = await setup(t);
  const everyday = "💻 Stays on this laptop (Ollama), with your open file.";
  assert.equal(mentor.workContext.lastSavedFile(), null, "there is no file at all");
  assert.equal(mentor.activeEditor(), null);
  assert.equal(mentor.previewRoute("why?").text, everyday);
  mentor.state.autoReview = false;
  const file = write("projects/p/app.js", "1;\n");
  mentor.setEditorContext({ file, content: "1;\n", workspaceFolders: [path.dirname(file)] });
  mentor.handleTerminalRun({ commandLine: "node app.js", cwd: path.dirname(file), exitCode: 1, output: "TypeError: x is not a function" });
  assert.ok(mentor.terminalFacts(), "(this output WILL be attached to the next question)");
  assert.equal(mentor.previewRoute("why?").text, everyday, "the preview doesn't say so");
});

// ---------------- Size and repeated work ----------------

test("M2 Step 3 (P11, fixed): a 450-line file + an 8,000-character selection + 6,000 characters of terminal output fit the 4,096-token request, and every cut is marked and recorded", async (t) => {
  const { mentor, post, write, chats, askAndWait } = await setup(t);
  const code = Array.from({ length: 450 }, (_, i) => `const value${i} = "${"x".repeat(80)}";`).join("\n");
  const file = write("projects/big/app.js", code);
  await post("/context", { file, content: code, selection: { startLine: 1, endLine: 80, text: "y".repeat(8000) }, workspaceFolders: [path.dirname(file)] });
  mentor.state.autoReview = false;
  mentor.handleTerminalRun({ commandLine: "node app.js", cwd: path.dirname(file), exitCode: 1, output: `Error: ${"E".repeat(5990)}` });
  await askAndWait("what is wrong?");
  const body = chats().at(-1).body;
  const user = lastUserMessage(body);
  assert.equal(body.options.num_ctx, 4096, "the everyday context size (unchanged)");
  const estimatedTokens = Math.ceil(body.messages.map((m) => m.content).join("").length / 2.5); // the measured gemma3:4b rate
  const budget = Math.floor((4096 - 500) * 0.9);
  assert.ok(estimatedTokens <= budget, `estimated ${estimatedTokens} tokens ≤ ${budget} (the context minus the answer, 10% kept free)`);
  assert.match(user, /… lines \d+–450 not shown …/, "the file is a marked window");
  assert.ok(!user.includes("y".repeat(8000)) && /characters not shown/.test(user), "the selection is cut, with a marker");
  assert.match(user, /E{50}/, "the END of the terminal output is kept");
  const cut = Object.fromEntries(mentor.lastContext.truncated.map((c) => [c.source, c]));
  assert.ok(cut.file && cut.selection && cut.terminal, `every cut source is recorded: ${Object.keys(cut).join(", ")}`);
  assert.equal(cut.selection.originalChars, 8000);
  assert.ok(cut.selection.includedChars < 8000);
  assert.equal(cut.terminal.originalChars, 5997);
});

test("M2 Step 3 (P12, fixed, D5, C3): a typed question on unchanged content reuses the lesson check, says it's cached and when it ran, and claims nothing", async (t) => {
  const { mentor, post, write, runs, askAndWait } = await setup(t);
  await mentor.sandboxChecking; // the sandbox's state is part of the cache key: let it settle first
  const file = write("lessons/a/app.js", 'console.log("same");\n');
  await post("/context", { file, content: 'console.log("same");\n' });
  runs.length = 0;
  const first = await askAndWait("what does this print?");
  const second = await askAndWait("what does this print?");
  assert.equal(runs.filter((f) => f === file).length, 1, "the check ran once");
  assert.doesNotMatch(first.evidence.headline, /cached/);
  assert.match(second.evidence.headline, /cached from \d\d:\d\d \(content unchanged since\)/, "the second says it's cached, and when it ran");
  await post("/context", { file, content: 'console.log("changed");\n' });
  await askAndWait("what does this print?");
  assert.equal(runs.filter((f) => f === file).length, 2, "(control: changed content runs again)");
});

test("KEEP (C3): Review always runs a fresh check, even when the content is unchanged", async (t) => {
  const { mentor, post, write, runs, done } = await setup(t);
  const file = write("lessons/a/app.js", 'console.log("same");\n');
  await post("/context", { file, content: 'console.log("same");\n' });
  runs.length = 0;
  for (let i = 1; i <= 2; i++) {
    mentor.reviewFile(file);
    await waitFor(() => done().length === i, 15000, `review ${i}`);
  }
  assert.equal(runs.filter((f) => f === file).length, 2);
});

// ---------------- Planner ----------------

test("CHARACTERIZATION P13 (D4; Step 3 took the project tree out of the planner's prompt, the checkbox comes in Step 4): the planner still picks the open project without asking, and drops the file content the extension sends", async (t) => {
  const { mentor, post, outsideDir } = await setup(t);
  const project = outsideDir();
  const server = path.join(project, "src", "server.js");
  fs.mkdirSync(path.dirname(server), { recursive: true });
  fs.writeFileSync(server, "1;\n");
  const planner = new Planner(mentor);
  await post("/context", { file: server, content: "1;\n", workspaceFolders: [project] });
  assert.equal(planner.existingProject(), path.resolve(project), "the open project is used, no checkbox");
  const calls = [];
  planner.plan = (...args) => { calls.push(args); return { ok: true }; };
  const res = await post("/command", { command: "plan", goal: "a shop api with products", file: server, content: "FILE_CONTENT_SENT" });
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [["a shop api with products"]], "only the goal reaches the planner");
});

// ---------------- Privacy that must not change ----------------

test("KEEP (M1): a 🌐 general question attaches nothing, even with an open file, a selection and terminal output available", async (t) => {
  const { mentor, post, write, chats, askAndWait } = await setup(t);
  const file = write("projects/ws/app.js", "const EDITOR_MARKER = 1;\n");
  await post("/context", { file, content: "const EDITOR_MARKER = 1;\n", selection: { startLine: 1, endLine: 1, text: "SELECTION_MARKER" }, workspaceFolders: [path.dirname(file)] });
  mentor.state.autoReview = false;
  mentor.handleTerminalRun({ commandLine: "node app.js", cwd: path.dirname(file), exitCode: 1, output: "TypeError: TERMINAL_MARKER" });
  const job = await askAndWait("what is a loop?", { general: true });
  assert.equal(job.brain, "local", "(no Groq key in tests)");
  const sent = JSON.stringify(chats().at(-1).body.messages);
  for (const marker of ["EDITOR_MARKER", "SELECTION_MARKER", "TERMINAL_MARKER", "app.js"]) assert.ok(!sent.includes(marker), `${marker} was attached`);
  assert.match(sent, /what is a loop\?/);
});
