// M2 Step 0: characterization tests. They pin how Kiritan handles context TODAY (at tag m1), before M2 changes it.
//
// Two kinds of tests (see docs/m2-plan.md, "Findings"):
//   CHARACTERIZATION Pn (changes in Step N): today's behavior that M2 changes ON PURPOSE. When a step changes it,
//     the test is updated in that step and listed in m2-baseline.md as an intended change, never silently.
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

test("CHARACTERIZATION P1 (changes in Step 1): after VS Code disconnects, its last file, unsaved content and selection are still used", async (t) => {
  const { mentor, post, write, lastPrompt, askAndWait } = await setup(t);
  const file = write("lessons/a/app.js", "const saved = 1;\n");
  const res = await post("/context", { file, language: "javascript", dirty: true, content: "const UNSAVED_MARKER = 2;\n", selection: { startLine: 1, endLine: 1, text: "const UNSAVED_MARKER = 2;" } });
  assert.equal(res.status, 200);
  mentor.editorConnected = false; // exactly what the connection timer does after 60 s without a request
  assert.equal(mentor.activeEditor()?.file, file, "still the active file");
  assert.equal(mentor.activeEditor()?.selection?.text, "const UNSAVED_MARKER = 2;", "still the remembered selection");
  await askAndWait("what does this do?");
  assert.match(lastPrompt(), /the file I have open in VS Code \(lessons\/a\/app\.js\)/);
  assert.match(lastPrompt(), /UNSAVED_MARKER/, "the closed editor's unsaved content is used");
  assert.equal(new GitCoach(mentor).folder(), path.dirname(file), "the Commit coach also uses the closed editor's folder");
});

test("CHARACTERIZATION P2 (changes in Step 1): a file you are still on is forgotten after 30 minutes without edits, even while connected", async (t) => {
  const { mentor, post, write, lastPrompt, askAndWait } = await setup(t);
  const other = write("lessons/b/other.js", "const OTHER_FILE_MARKER = 1;\n");
  const file = write("lessons/a/app.js", "const STILL_OPEN = 1;\n");
  const old = new Date(Date.now() - 10 * MINUTE);
  fs.utimesSync(file, old, old); // other.js is the newest file on disk
  await post("/context", { file, content: "const STILL_OPEN = 1;\n" });
  mentor.editor.updatedAt = Date.now() - 31 * MINUTE; // no change sent for 31 minutes (the extension only sends changes)
  assert.equal(mentor.editorConnected, true, "VS Code is still connected");
  assert.equal(mentor.activeEditor(), null, "...but the open file is forgotten");
  await askAndWait("what does this do?");
  assert.match(lastPrompt(), /the file I changed most recently \(lessons\/b\/other\.js\)/, "a different file is attached instead");
  assert.ok(other);
});

test("CHARACTERIZATION P4 (changes in Steps 1–2): no ordering: a message numbered 41 arriving after 42 still wins, and seq is dropped", async (t) => {
  const { mentor, post, write } = await setup(t);
  const a = write("projects/x/a.js", "1;\n");
  const b = write("projects/x/b.js", "2;\n");
  await post("/context", { seq: 42, session: "0123456789abcdef0123456789abcdef", file: a, content: "1;\n" });
  await post("/context", { seq: 41, session: "0123456789abcdef0123456789abcdef", file: b, content: "2;\n" });
  assert.equal(mentor.activeEditor().file, b, "the last arrival wins, whatever its number");
  assert.equal("seq" in mentor.editor, false, "the number isn't even kept");
  assert.equal("session" in mentor.editor, false);
});

test("CHARACTERIZATION P15 (changes in Steps 1–2): two VS Code windows aren't told apart: the active file flips to whichever sent last", async (t) => {
  const { mentor, post, write } = await setup(t);
  const a = write("projects/ws-a/a.js", "1;\n");
  const b = write("projects/ws-b/b.js", "2;\n");
  await post("/context", { file: a, content: "1;\n", workspaceFolders: [path.dirname(a)] });
  await post("/context", { file: b, content: "2;\n", workspaceFolders: [path.dirname(b)] });
  assert.equal(mentor.activeEditor().file, b);
  await post("/context", { file: a, content: "1;\n", workspaceFolders: [path.dirname(a)] });
  assert.equal(mentor.activeEditor().file, a, "flips back: nothing identifies the window");
});

test("CHARACTERIZATION P14 (changes in Steps 1–2): a deleted file still open in a tab looks like a normal active file", async (t) => {
  const { mentor, post, root } = await setup(t);
  const gone = path.join(root, "projects", "gone", "deleted.js"); // never created on disk
  assert.equal((await post("/context", { file: gone, content: "const STILL_IN_TAB = 1;\n" })).status, 200);
  assert.equal(fs.existsSync(gone), false);
  assert.equal(mentor.activeEditor().file, gone);
  assert.equal(mentor.codeFor(gone), "const STILL_IN_TAB = 1;\n");
  assert.equal("exists" in mentor.editor, false, "nothing says it's deleted");
});

// ---------------- Input checks in core ----------------

test("CHARACTERIZATION P5 (changes in Step 1): core accepts a .env as the active file (the extension filters it; core doesn't re-check) and resolves a relative path against its own folder", async (t) => {
  const { mentor, post, root } = await setup(t);
  const env = path.join(root, "projects", "shop", ".env");
  assert.equal((await post("/context", { file: env, content: "GREETING=hi\n" })).status, 200);
  assert.equal(path.basename(mentor.activeEditor().file), ".env");
  assert.equal(mentor.activeEditor().content, "GREETING=hi\n");
  await post("/context", { file: "relative.js", content: "x" });
  assert.equal(mentor.activeEditor().file, path.resolve("relative.js"), "resolved against Kiritan's working folder");
});

test("CHARACTERIZATION P6 (changes in Step 1): a file outside CODE_HERO that is 'active' with no content is read from disk, past the size limit", async (t) => {
  const { mentor, post, outsideDir } = await setup(t, { maxFileKB: 1 });
  const dir = outsideDir();
  const big = path.join(dir, "big.js");
  fs.writeFileSync(big, "// x\n".repeat(600)); // 3,000 bytes, over the 1 KB limit
  await post("/context", { file: big, content: fs.readFileSync(big, "utf8") });
  assert.equal(mentor.activeEditor().content, null, "too big, so the content was dropped...");
  assert.equal(mentor.codeFor(big).length, 3000, "...but codeFor reads the whole file from disk");
  const notActive = path.join(dir, "other.js");
  fs.writeFileSync(notActive, "1;\n");
  assert.throws(() => mentor.codeFor(notActive), /only reads files inside CODE_HERO/, "(a file outside that isn't active is refused)");
});

// ---------------- Terminal ----------------

test("CHARACTERIZATION P7 (changes in Steps 1 + 3): a typed question attaches terminal output from another project, even from a run that succeeded", async (t) => {
  const { post, write, root, lastPrompt, askAndWait } = await setup(t);
  const file = write("projects/ws-a/app.js", "const A = 1;\n");
  await post("/context", { file, content: "const A = 1;\n", workspaceFolders: [path.dirname(file)] });
  await post("/terminal", { commandLine: "node other.js", cwd: path.join(root, "projects", "ws-b"), exitCode: 0, output: "OTHER_WORKSPACE_OUTPUT ran fine" });
  await askAndWait("explain my code");
  assert.match(lastPrompt(), /My last terminal command: `node other\.js` \(exit code 0\)/);
  assert.match(lastPrompt(), /OTHER_WORKSPACE_OUTPUT/);
});

test("CHARACTERIZATION P8 (changes in Steps 1 + 3): Debug uses a failed run of ANY age and pairs it with the active file, though the error points elsewhere", async (t) => {
  const { mentor, post, write, root } = await setup(t);
  const teacher = new Teacher(mentor);
  mentor.state.autoReview = false; // so the failed run isn't explained right away (not what this test is about)
  const active = write("lessons/a/app.js", 'console.log("runs fine");\n');
  await post("/context", { file: active, content: 'console.log("runs fine");\n', workspaceFolders: [path.join(root, "lessons")] });
  await post("/terminal", { commandLine: "node other.js", cwd: path.join(root, "lessons", "b"), exitCode: 1, output: "other.js:3\nReferenceError: OLD_ERROR_MARKER is not defined\n    at other.js:3:1" });
  mentor.lastTerminal.at = Date.now() - 2 * 60 * MINUTE; // two hours ago
  assert.equal(mentor.terminalFacts(), "", "(typed questions stop using it after 10 minutes...)");
  await teacher.startDebug();
  assert.equal(teacher.state.mode, "debug", "...but Debug still does");
  assert.equal(teacher.state.debug.source, "terminal");
  assert.match(teacher.state.debug.error.message, /OLD_ERROR_MARKER/);
  assert.equal(teacher.state.debug.file, active, "paired with the active file, not other.js");
});

// ---------------- Which file, without VS Code ----------------

test("CHARACTERIZATION P9 (changes in Step 1, D1): without VS Code, a question attaches the newest file on disk, even a test leftover in _e2e-*", async (t) => {
  const { mentor, write, lastPrompt, askAndWait } = await setup(t);
  const mine = write("lessons/01/mine.js", "const MINE = 1;\n");
  write("lessons/_e2e-vscode-test/hello.js", "const LEFTOVER_MARKER = 1;\n");
  const old = new Date(Date.now() - 10 * MINUTE);
  fs.utimesSync(mine, old, old);
  assert.equal(mentor.state.lastFile, null, "nothing was saved this session");
  assert.equal(mentor.activeEditor(), null, "VS Code never connected");
  await askAndWait("why does it fail?");
  assert.match(lastPrompt(), /the file I changed most recently \(lessons\/_e2e-vscode-test\/hello\.js\)/);
  assert.match(lastPrompt(), /LEFTOVER_MARKER/);
});

// ---------------- Preview ----------------

test("CHARACTERIZATION P10 (changes in Step 4): the preview says 'with your open file' when there is no file, and never mentions terminal output", async (t) => {
  const { mentor } = await setup(t);
  const everyday = "💻 Stays on this laptop (Ollama), with your open file.";
  assert.equal(mentor.newestFile(), null, "there is no file at all");
  assert.equal(mentor.previewRoute("why?").text, everyday);
  mentor.state.autoReview = false;
  mentor.handleTerminalRun({ commandLine: "node app.js", cwd: mentor.root, exitCode: 1, output: "TypeError: x is not a function" });
  assert.ok(mentor.terminalFacts(), "(this output WILL be attached to the next question)");
  assert.equal(mentor.previewRoute("why?").text, everyday, "the preview doesn't say so");
});

// ---------------- Size and repeated work ----------------

test("CHARACTERIZATION P11 (changes in Step 3): no size budget: a 450-line file + an 8,000-character selection + terminal output go into a 4,096-token request", async (t) => {
  const { mentor, post, write, chats, askAndWait } = await setup(t);
  const code = Array.from({ length: 450 }, (_, i) => `const value${i} = "${"x".repeat(80)}";`).join("\n");
  const file = write("projects/big/app.js", code);
  await post("/context", { file, content: code, selection: { startLine: 1, endLine: 80, text: "y".repeat(8000) } });
  mentor.state.autoReview = false;
  mentor.handleTerminalRun({ commandLine: "node app.js", cwd: path.dirname(file), exitCode: 1, output: `Error: ${"E".repeat(5990)}` });
  await askAndWait("what is wrong?");
  const body = chats().at(-1).body;
  const user = lastUserMessage(body);
  assert.equal(body.options.num_ctx, 4096, "the everyday context size");
  const estimatedTokens = Math.ceil(body.messages.map((m) => m.content).join("").length / 3.5);
  assert.ok(estimatedTokens > 4096, `estimated ${estimatedTokens} tokens for a 4,096-token context (what Ollama does with that is unmeasured)`);
  assert.match(user, /\(50 more lines not shown\)/, "the only trimming: numberLines' 400-line cap");
  assert.ok(user.includes("y".repeat(8000)), "the whole 8,000-character selection is included");
});

test("CHARACTERIZATION P12 (changes in Step 3, D5): every typed question runs the lesson check again, even when nothing changed", async (t) => {
  const { post, write, runs, askAndWait } = await setup(t);
  const file = write("lessons/a/app.js", 'console.log("same");\n');
  await post("/context", { file, content: 'console.log("same");\n' });
  runs.length = 0;
  await askAndWait("what does this print?");
  await askAndWait("what does this print?");
  assert.equal(runs.filter((f) => f === file).length, 2);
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

test("CHARACTERIZATION P13 (changes in Steps 2 + 4, D4): the planner uses the open project without asking, and drops the file content the extension sends", async (t) => {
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
