// M0 Step 2: secrets never leave the machine. Fake secrets of EVERY type are planted in a project file,
// a question, a provider error and a crash, and then we look where they must never appear:
// what the fake Groq and the fake Ollama received, every log file, errors.log, teaching.json and the window events.
// Then the Code-with-me rule: a proposal containing a placeholder is blocked; "Move it to .env" is the way out.
// All fake secrets are built at runtime (this file never contains key-shaped text).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig, describeCrash } from "../core.js";
import { Teacher } from "../teaching.js";
import { CoWorker } from "../cowork.js";
import { LiveCommentator } from "../live.js";
import { scanSecrets } from "../privacy.js";
import { startFakeOllama } from "./helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "./helpers/fake-groq.js";
import { waitFor } from "./helpers/mentor-setup.js";

const rnd = (n, chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789") => Array.from({ length: n }, (_, i) => chars[(i * 5 + 1) % chars.length]).join("");
const F = {
  groq: ["gsk", rnd(52)].join("_"),
  openai: ["sk", "proj", rnd(48)].join("-"),
  anthropic: ["sk", "ant", "api03", rnd(60)].join("-"),
  hf: ["hf", rnd(34)].join("_"),
  github: ["ghp", rnd(36)].join("_"),
  aws: ["AKIA", rnd(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")].join(""),
  awsSecret: rnd(40, "ABCDEFGHIJabcdefghij0123456789/+"),
  google: ["AIza", rnd(35)].join(""),
  slack: ["xoxb", "1234567890", rnd(24)].join("-"),
  stripe: ["sk", "live", rnd(24)].join("_"),
  jwt: [["ey", "J", rnd(20)].join(""), ["ey", "J", rnd(30)].join(""), rnd(43)].join("."),
  bearer: rnd(32),
  urlPassword: ["Lion", "2026", "q"].join(""),
  password: ["Bear", "2027", "z"].join(""),
  known: ["pw", rnd(10), "end"].join("-"), // a format no pattern knows: only caught because it's in .env
  pemBody: rnd(64),
};
const PEM = [["-----BEGIN", "PRIVATE KEY-----"].join(" "), F.pemBody, ["-----END", "PRIVATE KEY-----"].join(" ")].join("\n");
const leaked = (text) => Object.entries(F).filter(([, v]) => String(text).includes(v)).map(([k]) => k);

const PROJECT_CODE = [
  `const groq = "${F.groq}";`,
  `const openai = "${F.openai}";`,
  `const anthropic = "${F.anthropic}";`,
  `const hf = "${F.hf}";`,
  `const gh = "${F.github}";`,
  `const awsId = "${F.aws}";`,
  `const aws_secret_access_key = "${F.awsSecret}";`,
  `const google = "${F.google}";`,
  `const slack = "${F.slack}";`,
  `const stripe = "${F.stripe}";`,
  `const session = "${F.jwt}";`,
  `const dbUrl = "postgres://shop:${F.urlPassword}@localhost:5432/shop";`,
  `const headers = { Authorization: "Bearer ${F.bearer}" };`,
  `const dbPassword = "${F.password}";`,
  `const other = "${F.known}";`,
  `const pem = \`${PEM}\`;`,
  "module.exports = { groq };",
  "",
].join("\n");

let ollama;
let groq;
test.before(async () => {
  ollama = await startFakeOllama();
  groq = await startFakeGroq();
});
test.after(async () => {
  await ollama.close();
  await groq.close();
});

async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-secrets-"));
  fs.writeFileSync(path.join(root, "PROGRESS.md"), "**Current phase:** 1 (JavaScript basics)\n");
  const write = (rel, content) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };
  const envFile = write(".kiritan-env", `GROQ_API_KEY=${FAKE_KEY}\nMY_SERVICE_TOKEN=${F.known}\n`);
  groq.requests.length = 0;
  groq.fail = null;
  groq.respond = () => "GOOD: Clear names.\nFIX: Line 1: move the key to .env.\nHINT: Use process.env.\nTEST IT: Run it.\nSAY: Move the keys out of the code.";
  ollama.requests.length = 0;
  ollama.respond = () => "GOOD: ok.\nFIX: Nothing major\nHINT: Keep going.\nTEST IT: Run it.\nSAY: Fine.";
  const logDir = path.join(root, "logs");
  const config = loadConfig({ ollamaUrl: ollama.url, watchFolders: ["lessons", "projects"], cloud: { url: groq.url } }, { file: null });
  const mentor = new Mentor({ config, root, logDir, envFile });
  const teacher = new Teacher(mentor);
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
  });
  // Everything Kiritan wrote to disk (logs, activity.jsonl, teaching.json, undo copies, the audit log...).
  // The audit log writes in the background (M0 Step 3): wait for it, and skip files that vanish while
  // listing (its lock file and temp files come and go).
  const saved = async () => {
    await mentor.audit.flush();
    if (!fs.existsSync(logDir)) return "";
    const read = (f) => { try { return fs.statSync(f).isFile() ? fs.readFileSync(f, "utf8") : ""; } catch { return ""; } };
    return fs.readdirSync(logDir, { recursive: true }).map((rel) => read(path.join(logDir, rel))).join("\n");
  };
  const chatBodies = (fake) => fake.requests.filter((r) => /chat/.test(r.path)).map((r) => JSON.stringify(r.body)).join("\n");
  const latest = () => events.filter((e) => e.type === "proposal").at(-1)?.data;
  return { mentor, teacher, coworker, events, write, root, logDir, saved, chatBodies, latest };
}

test("a review of a file full of secrets: the local model gets ONLY placeholders, Groq gets nothing, nothing reaches the logs", async (t) => {
  const { mentor, write, saved, chatBodies, events } = await setup(t);
  const file = write("projects/shop/config.js", PROJECT_CODE);
  assert.equal(scanSecrets(PROJECT_CODE).length >= 15, true, "every planted secret is recognizable");
  await mentor.reviewFile(file);
  // M1 Step 3: a review is private code, so it's answered on this laptop (before: Groq was asked).
  assert.equal(chatBodies(groq), "", "Groq received nothing");
  const sent = chatBodies(ollama);
  assert.ok(sent.length > 0, "the local model was asked");
  assert.deepEqual(leaked(sent), [], "no planted secret reached the local model either (M0: placeholders for every AI)");
  assert.match(sent, /⟦REDACTED:groq-key#1⟧/);
  assert.match(sent, /Privacy rule: text like/, "the prompt says what placeholders are");
  const job = events.filter((e) => e.type === "job-done").at(-1).data;
  assert.ok(job.notes.some((n) => /^🔑 \d+ secrets were hidden before asking the AI/.test(n)), job.notes.join("\n"));
  assert.ok(job.notes.some((n) => /^🔑 Line 1 has a Groq API key in the code/.test(n)), "a hard-coded secret warning, found by code");
  assert.deepEqual(leaked(await saved()), [], "no planted secret in any saved file");
});

// M1 Step 3: before, this test made Groq fail (500) so the question fell back to Ollama. Now a question with your
// code context never goes to Groq, and even a question you mark "general" stays local when it contains a secret.
test("a pasted secret in a question: the LOCAL request gets placeholders; marked 'general', it still stays local, and the block is audited", async (t) => {
  const { mentor, write, saved, chatBodies } = await setup(t);
  write("projects/shop/config.js", PROJECT_CODE);
  const question = `why does my key ${F.groq} and my password ${F.password} not work?`;
  await mentor.ask(question);
  assert.ok(chatBodies(ollama).length > 0, "the local model answered");
  assert.deepEqual(leaked(chatBodies(ollama)), [], "no planted secret reached the local model");

  const localBefore = chatBodies(ollama).length;
  await mentor.ask(question, { general: true });
  assert.ok(chatBodies(ollama).length > localBefore, "marked general, but the secret check kept it on this laptop");
  assert.equal(chatBodies(groq), "", "Groq received nothing at all");
  assert.deepEqual(leaked(chatBodies(ollama)), [], "still only placeholders");
  const files = await saved();
  assert.deepEqual(leaked(files), [], "the question title in the log is hidden too");
  assert.match(files, /"type":"route\.blocked-by-privacy"[^\n]*"why":"secret"/, "the audit log says a general question was kept local because of a secret (a label, never the value)");
});

// M1 Step 4 (decision B): the gap found in Step 3. A password typed as plain words in a NORMAL question, when the
// attached file does NOT contain the same value: before, it reached the local model and the daily log as plain text.
test("a password typed as plain words in a NORMAL question: a placeholder for the LOCAL model too, and nothing on disk", async (t) => {
  const { mentor, write, saved, chatBodies } = await setup(t);
  write("projects/shop/login.js", 'function login(user) {\n  return check(user);\n}\n');
  const typed = ["Wolf", "2028", "q!"].join(""); // built at runtime, like every fake secret here
  await mentor.ask(`my password is ${typed} and login fails, why?`);
  const sent = chatBodies(ollama);
  assert.ok(sent.length > 0, "the local model answered");
  assert.ok(!sent.includes(typed), "the local model never received the typed password");
  assert.match(sent, /⟦REDACTED:prose-secret#1⟧/);
  assert.equal(chatBodies(groq), "", "and Groq received nothing (a normal question stays local)");
  const files = await saved();
  assert.ok(!files.includes(typed), "not in the daily log, activity, audit log or any other saved file");
});

test("a provider error that echoes a secret: hidden in the window, the fallback note and the logs", async (t) => {
  const { mentor, events, saved } = await setup(t);
  groq.fail = { status: 400, message: `Invalid value near '${F.openai}' and ${FAKE_KEY}` };
  await mentor.ask("what is a loop?", { general: true }); // M1 Step 3: only a general question reaches Groq
  assert.ok(groq.requests.filter((r) => r.path.endsWith("/chat/completions")).length >= 1, "Groq really was asked (and echoed the secrets); a 400 is retried once without reasoning_effort");
  const visible = JSON.stringify(events);
  assert.match(visible, /Groq refused the request/, "the error is still explained");
  assert.deepEqual(leaked(visible), []);
  assert.ok(!visible.includes(FAKE_KEY), "the Groq key itself too");
  assert.deepEqual(leaked(await saved()), []);
});

test("errors.log and the error popup: secrets hidden, the home folder becomes ~", () => {
  const err = new Error(`connect failed: postgres://shop:${F.urlPassword}@localhost/shop`);
  err.stack = `${err.message}\n    at connect (${os.homedir()}\\Documents\\shop\\db.js:3:9)`;
  const crash = describeCrash("unhandledRejection", err, new Date("2026-11-28T10:00:00Z"));
  assert.deepEqual(leaked(crash.line + crash.message), []);
  assert.ok(!crash.line.toLowerCase().includes(os.homedir().toLowerCase()));
  assert.match(crash.line, /^2026-11-28T10:00:00\.000Z unhandledRejection: connect failed: .*\n {4}at connect \(~\\Documents\\shop\\db\.js:3:9\)\n$/);
});

test("teaching.json: secrets in saved text are hidden, but file paths stay exact (they're used after a restart)", async (t) => {
  const { teacher, root } = await setup(t);
  const file = path.join(root, "projects", "shop", "config.js");
  teacher.state.problem = { key: "x", kind: "review", file, title: "Fix", description: `token = "${F.github}"`, level: 0, hints: [`use ${F.stripe}`], attempts: 0, lastHash: null };
  teacher.save();
  const text = fs.readFileSync(teacher.file, "utf8");
  assert.deepEqual(leaked(text), []);
  assert.equal(JSON.parse(text).problem.file, file, "the real path is kept");
});

test("live comments: a hard-coded secret is a warning with its line, never its value", async (t) => {
  const { mentor } = await setup(t);
  const live = new LiveCommentator(mentor);
  const first = live.update("C:/p/server.js", `const express = require("express");\nconst key = "${F.groq}";\n`);
  const warning = first.items.find((i) => i.term === "hard-coded secret");
  assert.deepEqual([warning.line, warning.level, warning.label], [2, "warn", "🔑 Hard-coded Groq API key: move it to .env and read it with process.env"]);
  assert.deepEqual(leaked(JSON.stringify(first)), []);
  const moved = live.update("C:/p/server.js", `// a new first line\nconst express = require("express");\nconst key = "${F.groq}";\n`);
  assert.equal(moved, null, "moving it down a line isn't announced again (stable key)");
});

test("Code with me: a proposal with a placeholder is BLOCKED everywhere; 'Move it to .env' is the safe way out", async (t) => {
  const { mentor, coworker, write, root, latest, chatBodies, saved } = await setup(t);
  write("projects/shop/package.json", '{ "name": "shop" }\n');
  const file = write("projects/shop/server.js", `const key = "${F.groq}";\nconsole.log("start");\n`);
  // The fake AI does what a real one does: it copies the placeholder it was given back into the code.
  // (M1 Step 3: code tasks are answered by the local model.)
  ollama.respond = (body) => {
    const placeholder = body.messages.at(-1).content.match(/⟦REDACTED:groq-key#\d+⟧/)?.[0] ?? "(no placeholder?)";
    return `PLAN: Print a clearer message.\nFILE: projects/shop/server.js\n\`\`\`js\nconst key = "${placeholder}";\nconsole.log("server started");\n\`\`\`\nSAY: Clearer message.`;
  };
  mentor.editorConnected = true;
  const start = await mentor.waitForEditorEvents(-1);
  coworker.request({ kind: "fix", file });
  await waitFor(() => latest(), 5000, "proposal");
  const p = latest();
  assert.deepEqual(leaked(chatBodies(ollama)), [], "the AI never saw the key");
  assert.equal(chatBodies(groq), "", "and Groq received nothing");
  assert.ok(p.blocked, "blocked");
  assert.deepEqual(p.blocked.files, ["projects/shop/server.js"]);
  assert.deepEqual(leaked(JSON.stringify(p)), [], "the diff in the window masks the real key (the removed line comes from your file)");
  const toEditor = await mentor.waitForEditorEvents(start.seq, 300);
  assert.deepEqual(toEditor.events.filter((e) => e.type === "proposal"), [], "a blocked proposal never goes to VS Code");

  for (const via of ["window", "voice"]) {
    const r = coworker.accept(p.id, { via });
    assert.equal(r.ok, false, via);
    assert.equal(r.blocked, true);
  }
  assert.equal(coworker.resolveFromEditor({ id: p.id, action: "applied" }).ok, false, "VS Code can't mark it applied either");
  assert.equal(fs.readFileSync(file, "utf8"), `const key = "${F.groq}";\nconsole.log("start");\n`, "nothing changed");

  mentor.editorConnected = false; // the rest is written by Kiritan herself (CODE_HERO's projects/)
  const moved = await coworker.handle("moveToEnv", { id: p.id });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(moved.blocked, false);
  const next = latest();
  assert.equal(coworker.proposals.get(p.id).status, "replaced");
  assert.deepEqual(next.files.map((f) => f.label), ["projects/shop/server.js", "projects/shop/.env.example"]);
  assert.match(next.plan, /process\.env\.GROQ_API_KEY/);
  assert.match(next.plan, /type your real value after `GROQ_API_KEY=`. Kiritan never writes it/);
  assert.equal(next.run, "node --env-file=.env server.js (the --env-file flag loads .env into process.env)");
  assert.ok(next.checks.every((c) => c.ok), JSON.stringify(next.checks));

  assert.equal(coworker.accept(next.id, { via: "window" }).ok, true);
  assert.equal(fs.readFileSync(file, "utf8"), 'const key = process.env.GROQ_API_KEY;\nconsole.log("server started");\n');
  // M1 Step 4 check 2 (the learner): redaction must happen BEFORE anything is persisted. Accepting writes an undo copy
  // of the ORIGINAL file (the one with the key) under logs/undo/: it must not contain the key either.
  const undoDir = path.join(root, "logs", "undo");
  const undoCopies = fs.readdirSync(undoDir, { recursive: true }).filter((n) => n.endsWith(".txt")).map((n) => fs.readFileSync(path.join(undoDir, n), "utf8"));
  assert.ok(undoCopies.some((c) => c.includes("console.log(\"start\")")), "the undo copy of the original file exists");
  assert.deepEqual(leaked(undoCopies.join("\n")), [], "the undo copy on disk has the key hidden");
  assert.deepEqual(leaked(await saved()), [], "and nothing else saved contains it");
  const envExample = fs.readFileSync(path.join(root, "projects/shop/.env.example"), "utf8");
  assert.equal(envExample, "GROQ_API_KEY=your-key-here\n");
  assert.deepEqual(scanSecrets(envExample), [], "the template passes the commit scanner");
  assert.ok(!fs.existsSync(path.join(root, "projects/shop/.env")), "Kiritan never creates .env: you type the real value yourself");
  // Last: Undo still works, because it restores from memory (with the real value), not from the redacted disk copy.
  assert.equal(coworker.handle("undo", { id: next.id }).ok, true);
  assert.equal(fs.readFileSync(file, "utf8"), `const key = "${F.groq}";\nconsole.log("start");\n`, "your file is exactly as before, key included");
});

test("every way a proposal is made (also ready-made files like a build step) gets the same block", async (t) => {
  const { coworker, root } = await setup(t);
  const p = await coworker.proposeFiles({ title: "x", label: "projects/shop", files: [{ path: path.join(root, "projects/shop/db.js"), after: 'const pw = "⟦REDACTED:url-password#1⟧";\n' }] });
  assert.ok(p.blocked);
  assert.equal(coworker.accept(p.id).ok, false);
});
