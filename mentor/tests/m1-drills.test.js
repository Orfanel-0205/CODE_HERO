// M1 Step 6: release drills. Each test is one end-to-end drill through core.js with the fakes (fake Groq, fake
// Ollama, the network guard): no real provider, no key, no quota. What each drill proves is in its name.
// (Retries, the circuit breaker, Stop and 402 details have their own tests in reliability.test.js.)

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig, describeCrash, ROOT } from "../core.js";
import { Teacher } from "../teaching.js";
import { CoWorker } from "../cowork.js";
import { Planner } from "../planner.js";
import { GitCoach } from "../gitcoach.js";
import { LiveCommentator } from "../live.js";
import { startFakeOllama } from "./helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "./helpers/fake-groq.js";
import { waitFor } from "./helpers/mentor-setup.js";

const FIXED = "function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n";
const PLAN = `PROJECT: shop-api
SUMMARY: A small shop API.
STACK: Node.js, Express, PostgreSQL (pg), dotenv
QUESTIONS: none
FILE TREE:
\`\`\`text
shop-api/
  package.json
  src/
    server.js
\`\`\`
DATABASE:
\`\`\`sql
CREATE TABLE products (id SERIAL PRIMARY KEY, name TEXT NOT NULL);
\`\`\`
ENDPOINTS:
- GET /api/products: list products
STEPS:
1. Setup (files: package.json, src/server.js): an Express server
SAY: Here's the plan.`;
const git = (cwd, ...args) => execFileSync("git", ["-c", "init.defaultBranch=main", ...args], { cwd, stdio: "pipe" }).toString();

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

// The fake local model answers every kind of request in the format Kiritan expects. Like a real AI, it copies a
// placeholder it was given back into code.
function localAnswers(body) {
  const prompt = body.messages.at(-1).content;
  if (/PROJECT: a short-kebab-case-name/.test(prompt)) return PLAN;
  if (/MESSAGE: the commit message/.test(prompt)) return "MESSAGE: feat: add server\nWHY: Imperative.\nSAY: ok";
  if (/Answer in exactly this format:\nPLAN:/.test(prompt)) {
    const placeholder = prompt.match(/⟦REDACTED:[a-z-]+#\d+⟧/)?.[0];
    if (placeholder) return `PLAN: Clearer.\nFILE: projects/shop/server.js\n\`\`\`js\nconst key = "${placeholder}";\nconsole.log("server started");\n\`\`\`\nSAY: ok`;
    return `PLAN: Fixed.\nFILE: projects/calc/math.js\n\`\`\`js\n${FIXED}\`\`\`\nSAY: ok`;
  }
  return "GOOD: ok.\nFIX: Nothing.\nHINT: Keep going.\nTEST IT: Try it.\nSAY: Local answer.";
}

async function kiritan(t, { key = true, cloudEnabled = true, ollamaDown = false, lesson = false, env = "" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-drill-"));
  fs.writeFileSync(path.join(root, "PROGRESS.md"), "**Current phase:** 1 (JavaScript basics)\n");
  const write = (rel, content) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };
  if (lesson) {
    fs.cpSync(path.join(ROOT, "lessons", "_kit"), path.join(root, "lessons", "_kit"), { recursive: true });
    for (const rel of ["exercise.json", "tests/hello.test.js"]) write(`lessons/phase-1-javascript/01-hello/${rel}`, fs.readFileSync(path.join(ROOT, "lessons", "phase-1-javascript", "01-hello", rel), "utf8"));
    write("lessons/phase-1-javascript/01-hello/hello.js", 'print("Hello, CODE_HERO!");\n');
  }
  const envFile = write(".env", `${key ? `GROQ_API_KEY=${FAKE_KEY}\n` : ""}${env}`);
  groq.requests.length = 0;
  groq.fail = null;
  groq.usage = { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 };
  groq.limits = { requestsPerDay: 1000, requestsLeft: 999, tokensPerMinute: 8000, tokensLeft: 7000 };
  groq.respond = () => "A loop repeats code.\nSAY: A loop repeats code.";
  ollama.requests.length = 0;
  ollama.respond = localAnswers;
  const scheduled = [];
  const config = loadConfig({
    ollamaUrl: ollamaDown ? "http://127.0.0.1:9" : ollama.url, watchFolders: ["lessons", "projects"],
    cloud: { url: groq.url, enabled: cloudEnabled },
  }, { file: null });
  const mentor = new Mentor({
    config, root, logDir: path.join(root, "logs"), envFile,
    deps: { sleep: async () => {}, healthSchedule: (fn, ms) => { const job = { fn, ms, cancelled: false }; scheduled.push(job); return () => { job.cancelled = true; }; } },
  });
  const teacher = new Teacher(mentor);
  const coworker = new CoWorker(mentor);
  const planner = new Planner(mentor);
  const coach = new GitCoach(mentor);
  const events = [];
  const emit = mentor.emit.bind(mentor);
  mentor.emit = (type, data) => { events.push({ type, data }); return emit(type, data); };
  await mentor.start({ watch: false, warmUp: false });
  t.after(async () => {
    await mentor.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const of = (type) => events.filter((e) => e.type === type).map((e) => e.data);
  const groqChats = () => groq.requests.filter((r) => r.path.endsWith("/chat/completions"));
  const saved = async () => {
    await mentor.audit.flush();
    const dir = path.join(root, "logs");
    if (!fs.existsSync(dir)) return "";
    const read = (f) => { try { return fs.statSync(f).isFile() ? fs.readFileSync(f, "utf8") : ""; } catch { return ""; } };
    return fs.readdirSync(dir, { recursive: true }).map((rel) => read(path.join(dir, rel))).join("\n");
  };
  return { mentor, teacher, coworker, planner, coach, events, of, root, write, groqChats, saved, scheduled };
}

// ---------------- 2. Cloud disabled / no key ----------------

test("drill 2a: no Groq key → everything is answered on this laptop; the running fake Groq receives NOTHING (not even a model-list check)", async (t) => {
  const k = await kiritan(t, { key: false, lesson: true });
  await k.mentor.ask("what is a loop?");
  await k.mentor.ask("what is a loop?", { general: true });
  await k.mentor.reviewFile(path.join(k.root, "lessons/phase-1-javascript/01-hello/hello.js"));
  assert.deepEqual(k.of("job-done").map((j) => j.brain), ["local", "local", "local"]);
  assert.equal(groq.requests.length, 0, "no request of any kind reached Groq");
  assert.match(k.mentor.previewRoute("what is a loop?", { general: true }).text, /no cloud provider is set up/);
  assert.equal(k.mentor.usageSummary().cloud, null);
});

test("drill 2b: a key in .env but cloud.enabled: false → the same: nothing reaches Groq", async (t) => {
  const k = await kiritan(t, { key: true, cloudEnabled: false });
  await k.mentor.ask("what is a loop?", { general: true });
  assert.equal(k.of("job-done").at(-1).brain, "local");
  assert.equal(k.mentor.cloud, null);
  assert.equal(groq.requests.length, 0);
});

// ---------------- 3. Private tasks and unknown kinds never reach the cloud ----------------

test("drill 3: with Groq READY, every private job type (and an unknown kind with a forged cloud route) stays on this laptop", async (t) => {
  const k = await kiritan(t, { key: true, lesson: true });
  const hello = path.join(k.root, "lessons/phase-1-javascript/01-hello/hello.js");
  const math = k.write("projects/calc/math.js", "function add(a, b) {\n  return a - b;\n}\n\nmodule.exports = { add };\n");
  k.mentor.deps.captureScreen = async () => ({ imageBase64: "iVBORw0KGgo=", lines: ["TypeError: x is not a function"] });
  // M2 Step 3: the terminal and 💡 problem jobs only run with context Kiritan really received: an eligible failed run
  // (the active window's, inside its workspace) and a problem VS Code still reports. So the drill provides both.
  k.mentor.setEditorContext({ file: hello, content: fs.readFileSync(hello, "utf8"), workspaceFolders: [path.dirname(hello)], diagnostics: [{ line: 1, severity: "error", message: "Cannot find name 'print'.", source: "ts" }] });
  const autoReview = k.mentor.state.autoReview;
  k.mentor.state.autoReview = false; // registered here, explained by the job below (not twice)
  const { run } = k.mentor.handleTerminalRun({ commandLine: "node hello.js", output: "ReferenceError: print is not defined", cwd: path.dirname(hello), exitCode: 1 });
  k.mentor.state.autoReview = autoReview;
  const jobs = [
    k.mentor.ask("why does my code print nothing?"),
    k.mentor.reviewFile(hello),
    k.mentor.reviewFile(hello, { reviewMode: "engineering" }),
    k.mentor.enqueue({ type: "explain", file: hello, code: 'print("Hello")', name: "print", startLine: 1 }),
    k.mentor.enqueue({ type: "terminal", run, errorText: "ReferenceError: print is not defined" }),
    k.mentor.enqueue({ type: "guided", goal: "print a greeting", file: hello }),
    k.mentor.enqueue({ type: "problem", file: hello, problem: { line: 1, message: "Cannot find name 'print'.", severity: "error", source: "ts" } }),
    k.mentor.lookAtScreen({ countdown: 0 }),
  ];
  for (const job of jobs) await job;
  assert.deepEqual(k.coworker.request({ kind: "fix", file: math }), { ok: true });
  await waitFor(() => k.of("proposal").length > 0, 10000, "Code with me");
  assert.equal(k.planner.plan("a shopping API with products").ok, true);
  await waitFor(() => k.of("project-plan").length > 0, 10000, "plan");
  fs.mkdirSync(path.join(k.root, "projects", "repo"), { recursive: true });
  k.write("projects/repo/app.js", "console.log(1);\n");
  git(path.join(k.root, "projects", "repo"), "init", "-q");
  git(path.join(k.root, "projects", "repo"), "add", "app.js");
  await k.coach.run(path.join(k.root, "projects", "repo"));
  const forged = { cloud: true, reason: "cloud", provider: "groq", privacy: "no-training", dataClass: "general", optIn: true };
  const unknown = await k.mentor.askAI({ kind: "a-kind-nobody-knows", model: "gemma3:4b", messages: [{ role: "system", content: "x" }, { role: "user", content: "const secretPlan = 1;" }], route: forged });
  assert.equal(unknown.brain, "local", "an unknown kind with a forged cloud route is still answered locally");
  assert.deepEqual(k.of("job-error"), [], "every job really ran (a job that failed early would prove nothing)");
  assert.ok(k.of("job-done").length >= 9, `the AI jobs finished: ${k.of("job-done").length}`);
  assert.ok(k.of("git-coach").at(-1)?.message, "the Commit coach got its message from the local model");
  assert.equal(k.groqChats().length, 0, "11 kinds of private work, and not one chat request reached Groq");
  assert.ok(ollama.requests.filter((r) => r.path === "/api/chat").length >= 10, "the local model did the work");
});

// ---------------- 4. Outages, 402, rate limits: no privacy downgrade, no paid usage ----------------

test("drill 4: Groq outages, local failures, 402 and rate limits never move private work to the cloud or cause paid usage", async (t) => {
  const k = await kiritan(t, { key: true });
  groq.fail = { status: 503 };
  await k.mentor.ask("what is a loop?", { general: true });
  await k.mentor.ask("why does my code fail?");
  assert.deepEqual(k.of("job-done").map((j) => j.brain), ["local", "local"], "outage: the general question falls back to the laptop");
  assert.equal(k.groqChats().length, 3, "1 attempt + 2 retries, then no more");

  groq.fail = null;
  k.mentor.cloudState.pausedUntil = 0;
  k.mentor.cloudState.openCount = 0;
  const realUrl = k.mentor.config.ollamaUrl;
  k.mentor.config.ollamaUrl = "http://127.0.0.1:9"; // the local model fails in the middle of the session
  await k.mentor.ask("why does my code fail?");
  assert.equal(k.of("job-error").length, 1, "a private question that the laptop can't answer is an error...");
  assert.equal(k.groqChats().length, 3, "...and it is NOT sent to Groq instead");
  k.mentor.config.ollamaUrl = realUrl;
  k.mentor.localAvailable = false; // Ollama known to be down
  assert.match(k.mentor.previewRoute("why does my code fail?").text, /No AI answer: Ollama isn't running \(nothing sent\)\./, "the line doesn't promise an answer");
  assert.match(k.mentor.previewRoute("what is a loop?", { general: true }).text, /^☁ Goes to Groq/, "a general question can still go to Groq");
  await k.mentor.ask("why does my code fail?");
  assert.match(k.of("job-error").at(-1).message, /stays on this laptop, and Ollama isn't running/);
  assert.equal(k.groqChats().length, 3);
  k.mentor.localAvailable = true;

  groq.limits = { requestsPerDay: 1000, requestsLeft: 0, tokensPerMinute: 8000, tokensLeft: 7000 };
  await k.mentor.ask("what is a loop?", { general: true }); // answered; Groq says 0 left today
  await k.mentor.ask("what is an array?", { general: true }); // not even sent
  assert.equal(k.groqChats().length, 4, "a request Groq would refuse is never sent");

  k.mentor.cloudState.pausedUntil = 0;
  k.mentor.cloudState.limits = null;
  groq.fail = { status: 402 };
  await k.mentor.ask("what is a map?", { general: true });
  assert.equal(k.groqChats().length, 5, "the 402 itself: one request, never retried");
  groq.fail = null;
  for (const q of ["a", "b", "c"]) await k.mentor.ask(`what is ${q}?`, { general: true });
  assert.equal(k.groqChats().length, 5, "after a 402: zero further requests in this session (no paid usage)");
  await k.mentor.ask("what is a loop?", { general: true, allowCloud: false });
  assert.equal(k.groqChats().length, 5);
});

// ---------------- 6 + 7. Secrets across every sink; usage records hold no content ----------------

test("drill 6+7: secrets never reach an AI, a log, the audit log, an undo copy, teaching.json, an error line or the usage file", async (t) => {
  const known = ["pw", "KnownFormat99", "end"].join("-"); // a format no pattern knows: caught because it's in .env
  const k = await kiritan(t, { key: true, env: `MY_SERVICE_TOKEN=${known}\n` });
  const typed = ["Wolf", "2028", "q!"].join("");
  const groqKey = ["gsk", `${"D".repeat(4)}abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH`].join("_");
  k.write("projects/shop/package.json", '{ "name": "shop" }\n');
  const server = k.write("projects/shop/server.js", `const key = "${groqKey}";\nconsole.log("start");\n`);

  await k.mentor.ask(`QUESTION_MARKER my password is ${typed} and my token ${known} fail, why?`);
  await k.mentor.ask(`my password is ${typed}, what is a loop?`, { general: true });
  k.coworker.request({ kind: "fix", file: server });
  await waitFor(() => k.of("proposal").some((p) => p.blocked), 10000, "blocked proposal");
  const blocked = k.of("proposal").find((p) => p.blocked);
  await k.coworker.handle("moveToEnv", { id: blocked.id });
  const moved = k.of("proposal").at(-1);
  assert.equal(k.coworker.accept(moved.id, { via: "window" }).ok, true, "accepted: an undo copy of the ORIGINAL file (with the key) is written");
  k.teacher.state.problem = { key: "x", kind: "review", file: server, title: "Fix", description: `token = "${groqKey}"`, level: 0, hints: [`my password is ${typed}`, `use ${known}`], attempts: 0, lastHash: null };
  k.teacher.save();
  const crash = describeCrash("uncaughtException", new Error(`connect failed: my password is ${typed} near ${groqKey}`));

  const sent = JSON.stringify([...ollama.requests, ...groq.requests].map((r) => r.body));
  assert.ok((sent.match(/⟦REDACTED/g) ?? []).length >= 3, "(control: the secrets really were in the requests, as placeholders)");
  assert.ok(sent.includes("QUESTION_MARKER"), "(control: the question itself was sent)");
  const files = await k.saved();
  for (const [where, text] of [["AI requests", sent], ["saved files (logs, activity, audit, undo, teaching.json, usage)", files], ["errors.log line", crash.line + crash.message]]) {
    for (const [name, value] of [["typed password", typed], ["known .env value", known], ["Groq-shaped key", groqKey], ["the .env Groq key", FAKE_KEY]]) {
      assert.ok(!text.includes(value), `${name} found in ${where}`);
    }
  }
  assert.ok(fs.readdirSync(path.join(k.root, "logs", "undo"), { recursive: true }).some((n) => n.endsWith(".txt")), "(the undo copy really exists)");
  assert.ok(fs.existsSync(path.join(k.root, "logs", "teaching.json")), "(teaching.json really exists)");
  const usage = fs.readFileSync(path.join(k.root, "logs", "provider-usage.json"), "utf8");
  for (const marker of ["QUESTION_MARKER", "console.log", "Local answer", "loop", "password"]) assert.ok(!usage.includes(marker), `usage file holds no text: ${marker}`);
});

// ---------------- 8. Retention and migration ----------------

test("drill 8: retention (daily logs 90 days, usage 31 days) touches nothing else; an old config.json gets the new safe defaults", async (t) => {
  const k = await kiritan(t, { key: true });
  const logs = path.join(k.root, "logs");
  const now = new Date();
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const old = ymd(new Date(now.getFullYear() - 1, 0, 1));
  fs.writeFileSync(path.join(logs, `${old}.md`), "old log");
  fs.writeFileSync(path.join(logs, `${ymd(now)}.md`), "today's log");
  fs.mkdirSync(path.join(logs, "undo", "7"), { recursive: true });
  fs.writeFileSync(path.join(logs, "undo", "7", "0.txt"), "undo copy");
  const store = { version: 1, days: {} };
  for (let i = 0; i < 40; i++) store.days[ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 39 + i))] = { ollama: { requests: 1 } };
  fs.writeFileSync(path.join(logs, "provider-usage.json"), JSON.stringify(store));

  const deleted = await k.mentor.pruneDailyLogs(now);
  assert.deepEqual(deleted, [`${old}.md`], "only the daily log older than 90 days");
  for (const kept of [`${ymd(now)}.md`, path.join("undo", "7", "0.txt"), "provider-usage.json"]) assert.ok(fs.existsSync(path.join(logs, kept)), `kept: ${kept}`);
  assert.ok((await k.saved()).includes('"type":"retention.log-pruned"'), "the deletion was audited first");

  k.mentor.recordProviderUsage("ollama", { request: true });
  const days = Object.keys(JSON.parse(fs.readFileSync(path.join(logs, "provider-usage.json"), "utf8")).days);
  assert.equal(days.length, 31, "usage keeps 31 days");
  assert.equal(days.at(-1), ymd(now));

  const configFile = path.join(k.root, "old-config.json");
  fs.writeFileSync(configFile, JSON.stringify({ ollamaUrl: "http://localhost:11434", everydayModel: "gemma3:4b", cloud: { enabled: true } }));
  const config = loadConfig({}, { file: configFile });
  assert.equal(config.privacy.mayTrainProviders, false, "decision 3 holds for an old config");
  assert.equal(config.reliability.cloudRetries, 2);
  assert.equal(config.reliability.ollamaFirstTokenSeconds, 240);
  assert.equal(config.cloud.model, "openai/gpt-oss-120b", "missing keys inside a group get their defaults");
});

// ---------------- Nothing up: no cloud AND no Ollama ----------------

test("drill: nothing up (no Groq key, Ollama down) → Kiritan still starts; runs, tests, live comments, audit and the Commit coach's safety checks work; AI says why it can't answer", async (t) => {
  const k = await kiritan(t, { key: false, ollamaDown: true, lesson: true });
  assert.equal(k.mentor.localAvailable, false);
  assert.ok(k.of("info").some((i) => /no AI answers.*the rest works/.test(i.message)), "it says what still works");
  assert.deepEqual(k.of("ready"), [{ ai: "none" }], "it's ready, saying no AI can answer (before M1 Step 6, start() stopped at the Ollama check)");
  assert.equal(k.mentor.previewRoute("why is my loop wrong?").text, "💻 No AI answer: Ollama isn't running (nothing sent).", "the line under the ask box says so too, and nothing overwrites it");

  await k.mentor.sandboxChecking;
  assert.equal(k.mentor.sandboxStatus.state, "ok", "the sandbox self-test ran");
  const hello = path.join(k.root, "lessons/phase-1-javascript/01-hello/hello.js");
  await k.mentor.reviewFile(hello);
  assert.match(k.of("evidence").at(-1).label ?? JSON.stringify(k.of("evidence").at(-1)), /print is not defined|reported by the sandboxed run/, "the lesson file really ran (in the sandbox)");
  assert.match(k.of("job-error").at(-1).message, /no AI answer right now \(your code never goes to the cloud\)/);
  k.mentor.state.lastFile = hello;
  await k.mentor.runTests();
  assert.equal(k.of("tests").at(-1).result.ran, true, "the exercise tests ran");
  const live = new LiveCommentator(k.mentor);
  live.update(hello, "const x = 1;\n");
  const added = live.update(hello, "const x = 1;\nfunction greet(name) {\n  return `Hi ${name}`;\n}\n");
  assert.ok(added?.items.some((i) => i.line === 2), "live comments work (no AI involved)");

  const repo = path.join(k.root, "projects", "shop");
  fs.mkdirSync(repo, { recursive: true });
  k.write("projects/shop/.env", "DATABASE_PASSWORD=x\n");
  k.write("projects/shop/app.js", "console.log(1);\n");
  git(repo, "init", "-q");
  git(repo, "add", ".env", "app.js");
  const view = await k.coach.run(repo);
  assert.ok(view.warnings.some((w) => /\.env would be committed/.test(w.text)), "the Commit coach's safety warning is shown without any AI");
  assert.ok(view.commands.length > 0, "with the fix commands");
  assert.ok(k.of("git-coach").length > 0);

  await k.mentor.audit.flush();
  assert.ok(fs.readdirSync(path.join(k.root, "logs", "audit")).some((n) => n.endsWith(".jsonl")), "the audit log records");

  const check = k.scheduled.filter((j) => !j.cancelled).at(-1);
  assert.equal(check.ms, 60_000, "a free health check watches for Ollama");
  k.mentor.config.ollamaUrl = ollama.url; // Ollama starts
  await check.fn();
  assert.equal(k.mentor.localAvailable, true, "...and notices when it's running");
  assert.equal(k.mentor.previewRoute("why is my loop wrong?").text, "💻 Stays on this laptop (Ollama), with your open file.", "the line is back to normal");
  assert.ok(k.of("state").length > 0, "(a state event tells the window to refresh the line)");
});
