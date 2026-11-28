// Phase 4.5: Code with me. Kiritan writes code; code checks it; nothing changes until you accept.
// Fake Groq + fake Ollama, a temporary CODE_HERO folder. The real lesson 01 is copied in for the lessons tests.
// M1 Step 3: code tasks are private code, so the LOCAL model (the fake Ollama) writes every proposal, and every test
// checks at the end that Groq received no chat request at all (Groq is still set up, with a key, to prove it).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig, ROOT } from "../core.js";
import { Teacher } from "../teaching.js";
import { CoWorker } from "../cowork.js";
import { diffLines, diffHunks, diffStats } from "../diff.js";
import { parseCodeProposal } from "../prompts.js";
import { startFakeOllama } from "./helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "./helpers/fake-groq.js";
import { waitFor } from "./helpers/mentor-setup.js";

const BUGGY = "function add(a, b) {\n  return a - b;\n}\n\nmodule.exports = { add };\n";
const FIXED = "function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n";
const answerWith = (files, plan = "Changed - to + in add.", say = "add now adds.") =>
  `PLAN: ${plan}\n${files.map(([p, code]) => `FILE: ${p}\n\`\`\`js\n${code}\`\`\``).join("\n")}\nSAY: ${say}`;

let ollama;
let groq;
const groqChats = () => groq.requests.filter((r) => r.path.endsWith("/chat/completions"));
const ollamaChats = () => ollama.requests.filter((r) => r.path === "/api/chat");
test.before(async () => {
  ollama = await startFakeOllama();
  groq = await startFakeGroq();
});
test.after(async () => {
  await ollama.close();
  await groq.close();
});

async function setup(t, { withLesson = false, cloud = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-cowork-"));
  fs.writeFileSync(path.join(root, "PROGRESS.md"), "**Current phase:** 1 (JavaScript basics)\n");
  const write = (rel, content) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };
  if (withLesson) {
    fs.cpSync(path.join(ROOT, "lessons", "_kit"), path.join(root, "lessons", "_kit"), { recursive: true });
    for (const rel of ["exercise.json", "tests/hello.test.js", "hello.js"]) {
      write(`lessons/phase-1-javascript/01-hello/${rel}`, fs.readFileSync(path.join(ROOT, "lessons", "phase-1-javascript", "01-hello", rel), "utf8"));
    }
  }
  const envFile = write(".env", cloud ? `GROQ_API_KEY=${FAKE_KEY}\n` : "");
  groq.requests.length = 0;
  groq.fail = null;
  ollama.requests.length = 0;
  const config = loadConfig({ ollamaUrl: ollama.url, watchFolders: ["lessons", "projects"], cloud: { url: groq.url } }, { file: null });
  const mentor = new Mentor({ config, root, logDir: path.join(root, "logs"), envFile });
  new Teacher(mentor);
  const coworker = new CoWorker(mentor);
  const events = [];
  const emit = mentor.emit.bind(mentor);
  mentor.emit = (type, data) => {
    events.push({ type, data });
    return emit(type, data);
  };
  await mentor.start({ watch: false, warmUp: false });
  t.after(async () => {
    await mentor.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
    assert.equal(groqChats().length, 0, "M1 Step 3: Groq never received a code task (your code stays on this laptop)");
  });
  const proposals = () => events.filter((e) => e.type === "proposal").map((e) => e.data);
  const latest = () => proposals().at(-1);
  const done = () => events.filter((e) => e.type === "job-done").map((e) => e.data);
  return { mentor, coworker, events, write, root, proposals, latest, done };
}

test("diff: shows exactly which lines change, with a little context", () => {
  const ops = diffLines(BUGGY, FIXED);
  assert.deepEqual(diffStats(ops), { added: 1, removed: 1 });
  assert.deepEqual(ops.filter((o) => o.type !== "same").map((o) => `${o.type}:${o.text.trim()}`), ["del:return a - b;", "add:return a + b;"]);
  const long = `${"keep\n".repeat(30)}old\n${"keep\n".repeat(30)}`;
  const hunks = diffHunks(diffLines(long, long.replace("old", "new")));
  assert.equal(hunks.filter((h) => h.type === "gap").length, 2, "unchanged parts are folded away");
  assert.equal(diffStats(diffLines("", "a\nb\n")).added, 2, "a new file is all additions");
});

test("parser: complete files with FILE lines; a single block belongs to your file", () => {
  const two = parseCodeProposal(answerWith([["projects/calc/math.js", FIXED], ["math.test.js", "test();\n"]]), "projects/calc/math.js");
  assert.deepEqual(two.files.map((f) => f.path), ["projects/calc/math.js", "math.test.js"]);
  assert.equal(two.plan, "Changed - to + in add.");
  assert.equal(two.say, "add now adds.");
  const one = parseCodeProposal("PLAN: x\n```js\nconst a = 1;\n```\nSAY: ok", "projects/a.js");
  assert.deepEqual(one.files, [{ path: "projects/a.js", code: "const a = 1;\n", notes: [] }]);
});

test("parser (build steps): teaching NOTES per file, PACKAGES to install, and how to RUN it", () => {
  const answer = [
    "PLAN: An Express server with a health route.",
    "FILE: src/server.js",
    "```js",
    "const express = require('express');",
    "```",
    "NOTES:",
    "- express(): creates the web server (an Express app)",
    "- app.listen(): starts it on a port",
    "FILE: package.json",
    "```json",
    "{ \"name\": \"shop-api\" }",
    "```",
    "NOTES:",
    "- scripts.start: the command npm start runs",
    "PACKAGES: express dotenv pg",
    "RUN: npm start, then open http://localhost:3000/health",
    "SAY: Your server is ready.",
  ].join("\n");
  const parsed = parseCodeProposal(answer, null);
  assert.deepEqual(parsed.files.map((f) => f.path), ["src/server.js", "package.json"]);
  assert.deepEqual(parsed.files[0].notes, ["express(): creates the web server (an Express app)", "app.listen(): starts it on a port"]);
  assert.deepEqual(parsed.files[1].notes, ["scripts.start: the command npm start runs"]);
  assert.deepEqual(parsed.packages, ["express", "dotenv", "pg"]);
  assert.match(parsed.run, /^npm start, then open/);
  assert.deepEqual(parseCodeProposal("PACKAGES: none\nSAY: ok", null).packages, []);
});

test("fix in projects/: the local model writes it (never Groq), it's checked, NOTHING changes until Accept; Undo restores it", async (t) => {
  const { coworker, write, latest, done } = await setup(t);
  const file = write("projects/calc/math.js", BUGGY);
  ollama.respond = () => answerWith([["projects/calc/math.js", FIXED]]);
  assert.deepEqual(coworker.request({ kind: "fix", file }), { ok: true });
  await waitFor(() => latest(), 5000, "proposal");
  const p = latest();
  assert.equal(p.status, "pending");
  assert.equal(p.model, "gemma3:4b", "M1 Step 3: written on this laptop (before: ☁ gpt-oss-120b)");
  assert.deepEqual(p.files[0].stats, { added: 1, removed: 1 });
  assert.ok(p.checks.every((c) => c.ok), JSON.stringify(p.checks));
  assert.match(p.checks.at(-1).label, /Syntax checked \(not run\)/, "project code is never run automatically");
  assert.equal(fs.readFileSync(file, "utf8"), BUGGY, "your file is untouched before you accept");
  assert.match(done()[0].summary, /add now adds/);
  assert.equal(ollamaChats().length, 1, "one request, to the local model");
  assert.equal(groqChats().length, 0, "and none to Groq");

  assert.equal(coworker.handle("accept", { id: p.id }).ok, true);
  assert.equal(fs.readFileSync(file, "utf8"), FIXED, "accepted: written");
  assert.equal(latest().status, "applied");
  assert.equal(latest().canUndo, true);
  assert.equal(coworker.handle("undo", { id: p.id }).ok, true);
  assert.equal(fs.readFileSync(file, "utf8"), BUGGY, "undone: back to how it was");
  assert.equal(latest().status, "undone");
});

test("Reject changes nothing; a broken proposal is flagged and can't be accepted by voice", async (t) => {
  const { coworker, write, latest } = await setup(t);
  const file = write("projects/calc/math.js", BUGGY);
  ollama.respond = () => answerWith([["projects/calc/math.js", "function add(a, b) {\n  return a + ;\n}\n"]]);
  coworker.request({ kind: "fix", file });
  await waitFor(() => latest(), 5000, "proposal");
  assert.equal(latest().ok, false);
  assert.match(latest().checks[0].label, /syntax error, so don't accept it/);
  assert.equal(coworker.accept(latest().id, { via: "voice" }).ok, false, "voice can't accept a change that failed its checks");
  coworker.handle("reject", { id: latest().id });
  assert.equal(latest().status, "rejected");
  assert.equal(fs.readFileSync(file, "utf8"), BUGGY);
});

test("write tests: the new tests really run in a temporary copy; the test file only appears after Accept", async (t) => {
  const { coworker, write, latest, root } = await setup(t);
  const file = write("projects/calc/math.js", BUGGY);
  const tests = [
    'const test = require("node:test");',
    'const assert = require("node:assert/strict");',
    'const { add } = require("./math.js");',
    'test("adds two numbers", () => assert.equal(add(2, 3), 5));',
    'test("adds zero", () => assert.equal(add(4, 0), 4));',
    'test("is a function", () => assert.equal(typeof add, "function"));',
    "",
  ].join("\n");
  ollama.respond = () => answerWith([["projects/calc/math.test.js", tests]], "Three tests for add.", "Here are tests for add.");
  coworker.request({ kind: "tests", file });
  await waitFor(() => latest(), 15000, "proposal");
  const p = latest();
  assert.equal(p.files[0].label, "projects/calc/math.test.js");
  assert.equal(p.files[0].isNew, true);
  assert.match(p.checks.at(-1).label, /2 passing, 1 failing.*your code has a bug or the test is wrong/, p.checks.at(-1).label);
  assert.ok(!fs.existsSync(path.join(root, "projects/calc/math.test.js")), "not created before Accept");
  const prompt = ollamaChats().at(-1).body.messages.at(-1).content;
  assert.match(prompt, /FILE: projects\/calc\/math\.test\.js/);
  coworker.handle("accept", { id: p.id });
  assert.ok(fs.existsSync(path.join(root, "projects/calc/math.test.js")));
});

test("lessons rule: in lessons/ she asks first (no AI call); 'write it anyway' writes it, and the lesson's tests prove it", async (t) => {
  const { coworker, mentor, events, latest, root } = await setup(t, { withLesson: true });
  const file = path.join(root, "lessons/phase-1-javascript/01-hello/hello.js");
  const solution = fs.readFileSync(path.join(ROOT, "mentor/tests/fixtures/solutions/hello.js"), "utf8");
  ollama.respond = () => answerWith([["lessons/phase-1-javascript/01-hello/hello.js", solution]], "Replaced print with console.log.", "Now it prints.");
  const result = coworker.request({ kind: "fix", file });
  assert.deepEqual(result, { ok: true, gated: true });
  assert.match(events.find((e) => e.type === "code-gate").data.message, /hint first, or should I write it/);
  assert.equal(groqChats().length + ollamaChats().length, 0, "no AI call before you decide");

  coworker.handle("gate", { answer: "write" });
  await waitFor(() => latest(), 20000, "proposal");
  const check = latest().checks.at(-1);
  assert.match(check.label, /Lesson tests: [01]\/6 → 6\/6 passing/, check.label);
  assert.equal(latest().ok, true);
  assert.ok(mentor.queue.length === 0);
});

test("lessons rule: 'hint first' goes to the hint ladder instead", async (t) => {
  const { coworker, root } = await setup(t, { withLesson: true });
  const file = path.join(root, "lessons/phase-1-javascript/01-hello/hello.js");
  coworker.request({ kind: "fix", file });
  let hinted = false;
  coworker.mentor.teacher.moreHelp = () => { hinted = true; };
  assert.equal(coworker.handle("gate", { answer: "hint" }).hint, true);
  assert.equal(hinted, true);
  assert.equal(groqChats().length + ollamaChats().length, 0);
});

test("safety: files outside the folder, secret files and other folders are never written", async (t) => {
  const { coworker, write, latest, done } = await setup(t);
  const file = write("projects/calc/math.js", BUGGY);
  ollama.respond = () => answerWith([
    ["../../evil.js", "console.log('outside');\n"],
    [".env", "GROQ_API_KEY=stolen\n"],
    ["node_modules/x.js", "x\n"],
    ["projects/calc/math.js", FIXED],
  ]);
  coworker.request({ kind: "fix", file });
  await waitFor(() => latest(), 5000, "proposal");
  assert.deepEqual(latest().files.map((f) => f.label), ["projects/calc/math.js"]);
  assert.ok(done()[0].notes.some((n) => /Skipped 3 file\(s\)/.test(n)));
  assert.equal(coworker.request({ kind: "fix", file: path.join(coworker.mentor.root, "PROGRESS.md") }).ok, false, "only lessons/ and projects/");
});

test("stale protection: if your file changed after she wrote the proposal, Accept refuses to overwrite it", async (t) => {
  const { coworker, write, latest } = await setup(t);
  const file = write("projects/calc/math.js", BUGGY);
  ollama.respond = () => answerWith([["projects/calc/math.js", FIXED]]);
  coworker.request({ kind: "fix", file });
  await waitFor(() => latest(), 5000, "proposal");
  fs.writeFileSync(file, `${BUGGY}// my new work\n`);
  assert.equal(coworker.handle("accept", { id: latest().id }).ok, false);
  assert.equal(latest().status, "stale");
  assert.match(fs.readFileSync(file, "utf8"), /my new work/, "your newer work is safe");
});

test("with VS Code connected: the proposal goes to VS Code, Accept is applied there, and it reports back", async (t) => {
  const { coworker, mentor, write, latest } = await setup(t);
  const file = write("projects/calc/math.js", BUGGY);
  mentor.editorConnected = true;
  const start = await mentor.waitForEditorEvents(-1);
  ollama.respond = () => answerWith([["projects/calc/math.js", FIXED]]);
  coworker.request({ kind: "fix", file });
  await waitFor(() => latest(), 5000, "proposal");
  const first = await mentor.waitForEditorEvents(start.seq, 1000);
  assert.equal(first.events[0].type, "proposal");
  assert.equal(first.events[0].data.files[0].after, FIXED, "VS Code gets the full new file to show a real diff");
  assert.equal(first.events[0].data.files[0].path, file);

  coworker.handle("accept", { id: latest().id });
  assert.equal(latest().status, "applying");
  const second = await mentor.waitForEditorEvents(first.seq, 1000);
  assert.equal(second.events[0].type, "apply");
  assert.equal(fs.readFileSync(file, "utf8"), BUGGY, "Kiritan didn't write the file herself: VS Code does");
  coworker.resolveFromEditor({ id: latest().id, action: "applied" });
  assert.equal(latest().status, "applied");
  assert.equal(latest().canUndo, false, "undo happens in VS Code (Ctrl+Z)");
});

test("your own project OUTSIDE CODE_HERO: allowed only through VS Code; new files land next to yours, never inside CODE_HERO", async (t) => {
  const { coworker, mentor, latest, root } = await setup(t);
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "my-shop-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const file = path.join(workspace, "backend", "server.js");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const code = "const express = require('express');\nconst app = express();\nmodule.exports = app;\n";
  fs.writeFileSync(file, code);
  mentor.setEditorContext({ file, content: code, languageId: "javascript", workspaceFolders: [workspace], cursor: { line: 1, character: 1 }, diagnostics: [] });

  mentor.editorConnected = false;
  const refused = coworker.request({ kind: "write", file, instruction: "add a products route" });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /only write there through VS Code/);

  mentor.editorConnected = true;
  const routes = "const router = require('express').Router();\nrouter.get('/', (req, res) => res.json([]));\nmodule.exports = router;\n";
  ollama.respond = () => answerWith([["backend/server.js", `${code}app.use('/api/products', require('./routes/products'));\n`], ["backend/routes/products.js", routes]], "Added a products router.", "Added products.");
  assert.equal(coworker.request({ kind: "write", file, instruction: "add a products route" }).ok, true);
  await waitFor(() => latest(), 5000, "proposal");
  assert.deepEqual(latest().files.map((f) => f.isNew), [false, true]);
  const editorView = coworker.editorView(coworker.proposals.get(latest().id));
  assert.equal(editorView.files[1].path, path.join(workspace, "backend", "routes", "products.js"), "the new file goes next to YOUR server.js");
  assert.ok(!fs.existsSync(path.join(root, "backend")), "nothing is created inside CODE_HERO by mistake");

  coworker.handle("accept", { id: latest().id });
  assert.equal(latest().status, "applying", "VS Code applies it");
  assert.equal(fs.readFileSync(file, "utf8"), code, "Kiritan never writes outside CODE_HERO herself");
  mentor.editorConnected = false;
  coworker.update(coworker.proposals.get(latest().id), "pending", "");
  assert.equal(coworker.handle("accept", { id: latest().id }).ok, false, "without VS Code, an outside change can't be applied");
});

test("'write this' uses the comment on your cursor line; the local model writes it, even while Groq is up", async (t) => {
  const { coworker, mentor, write, latest } = await setup(t);
  const content = "// returns the biggest number in a list\n\nmodule.exports = {};\n";
  const file = write("projects/nums/max.js", content);
  mentor.setEditorContext({ file, content, languageId: "javascript", cursor: { line: 1, character: 3 }, diagnostics: [] });
  // M1 Step 3: before, this test made Groq fail (429) to see the local backup write it. Now Groq is up and still
  // isn't asked: code always stays on this laptop (setup's final check: no Groq chat at all).
  ollama.respond = () => answerWith([["projects/nums/max.js", "function max(list) {\n  return Math.max(...list);\n}\n\nmodule.exports = { max };\n"]], "Wrote max.", "Here is max.");
  coworker.request({ kind: "write" });
  await waitFor(() => latest(), 5000, "proposal");
  assert.equal(latest().model, "gemma3:4b", "the local model wrote it");
  const prompt = ollama.requests.filter((r) => r.path === "/api/chat").at(-1).body.messages.at(-1).content;
  assert.match(prompt, /What I want: returns the biggest number in a list/);
  assert.equal(coworker.request({ kind: "write", file: write("projects/nums/empty.js", "") }).ok, false, "no comment, no selection: she asks what to write");
});
