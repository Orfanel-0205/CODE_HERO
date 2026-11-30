// Integration tests: the real brain (core.js) talking to a fake Ollama. No GPU needed.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig } from "../core.js";
import { startFakeOllama, lastUserMessage } from "./helpers/fake-ollama.js";
import { HELLO_WITH_PRINT, INCIDENT_0613_ANSWER } from "./helpers/incident.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, timeoutMs = 5000, label = "condition") {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (check()) return;
    await sleep(20);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

let fake;
test.before(async () => { fake = await startFakeOllama(); });
test.after(async () => { await fake.close(); });

// A fresh mentor in a fresh temporary CODE_HERO folder for each test.
async function setup(t, overrides = {}, deps = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-core-"));
  fs.writeFileSync(path.join(root, "PROGRESS.md"), "**Current phase:** 1 (JavaScript basics)\n");
  fake.chunkDelayMs = 0;
  fake.respond = () => "GOOD: Clear names.\nFIX: Nothing major\nHINT: Keep going.\nTEST IT: Try an empty name.\nSAY: Nice and clear.";
  const config = loadConfig({ ollamaUrl: fake.url, watchFolders: ["lessons"], waitAfterSaveSeconds: 0.2, ...overrides }, { file: null });
  const mentor = new Mentor({ config, root, logDir: path.join(root, "logs"), deps });
  const events = [];
  const emit = mentor.emit.bind(mentor);
  mentor.emit = (type, data) => {
    events.push({ type, data, at: Date.now() });
    return emit(type, data);
  };
  await mentor.start({ watch: false, warmUp: false });
  const write = (rel, code) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, code);
    return file;
  };
  t.after(async () => {
    await mentor.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const done = () => events.filter((e) => e.type === "job-done").map((e) => e.data);
  return { mentor, events, write, root, done };
}

test("concurrency: typed questions are never dropped, run in order, and auto-reviews merge", async (t) => {
  const { mentor, events, write, done } = await setup(t);
  fake.chunkDelayMs = 15;
  fake.respond = (body) => `Answer to: ${lastUserMessage(body).match(/My question: (Q\d)/)?.[1] ?? "review"}\nSAY: ok`;
  const file = write("lessons/a/app.js", "const x = 1;\nconsole.log(x);\n");

  const first = mentor.reviewFile(file);                       // a long job is running...
  await waitFor(() => events.some((e) => e.type === "token"), 5000, "first token");
  const questions = ["Q1", "Q2", "Q3"].map((q) => mentor.ask(`${q} what is a loop?`));
  const autoA = mentor.reviewFile(file, { auto: true });       // ...review-on-save fires twice
  const autoB = mentor.reviewFile(file, { auto: true });

  const results = await Promise.all([first, ...questions, autoA, autoB]);
  assert.deepEqual(results.map((r) => r.status), ["done", "done", "done", "done", "replaced", "done"]);
  const titles = done().map((j) => j.title);
  assert.deepEqual(titles, [
    "Reviewing lessons/a/app.js",
    "You asked: Q1 what is a loop?",
    "You asked: Q2 what is a loop?",
    "You asked: Q3 what is a loop?",
    "Reviewing lessons/a/app.js",
  ], "questions keep their order and go before the automatic review");
  assert.equal(events.filter((e) => e.type === "queued" && !e.data.auto).length, 3);
  assert.equal(events.filter((e) => e.type === "job-error").length, 0);
});

test("Stop: cancels the running AI request within 1 second, closes the connection, clears the queue, and recovers", async (t) => {
  const { mentor, events } = await setup(t);
  fake.chunkDelayMs = 200;
  fake.respond = () => "word ".repeat(400);
  const abortedBefore = fake.aborted;

  const running = mentor.ask("long question");
  const waiting = mentor.ask("waiting question");
  await waitFor(() => events.some((e) => e.type === "token"), 5000, "streaming to start");

  const stoppedAt = Date.now();
  assert.equal(mentor.stop(), true);
  const [r1, r2] = await Promise.all([running, waiting]);
  assert.ok(Date.now() - stoppedAt < 1000, `stop took ${Date.now() - stoppedAt} ms`);
  assert.equal(r1.status, "cancelled");
  assert.equal(r2.status, "cancelled");
  await waitFor(() => fake.aborted > abortedBefore, 2000, "the AI connection to close");
  assert.ok(events.some((e) => e.type === "job-cancelled"));
  assert.ok(events.some((e) => e.type === "stopped"));
  assert.equal(mentor.queue.length, 0);
  assert.equal(events.filter((e) => e.type === "job-done").length, 0, "a cancelled answer is never shown as finished");

  fake.chunkDelayMs = 0;
  fake.respond = () => "Still here.\nSAY: Still here.";
  assert.equal((await mentor.ask("are you still there?")).status, "done");
});

test("regression 2026-11-10: the real 'print is not defined' error reaches the AI, and the invented answer is fact-checked", async (t) => {
  const { mentor, write, done } = await setup(t);
  const file = write("lessons/01-hello/hello.js", HELLO_WITH_PRINT);
  fake.respond = () => INCIDENT_0613_ANSWER; // replay the real bad answer

  assert.equal((await mentor.reviewFile(file)).status, "done");

  const prompt = lastUserMessage(fake.requests.filter((r) => r.path === "/api/chat").at(-1).body);
  assert.match(prompt, /ReferenceError: print is not defined/, "the AI was given the real error");
  const job = done().at(-1);
  assert.equal(job.evidence.status, "error");
  assert.equal(job.evidence.headline, "ReferenceError: print is not defined · reported by the sandboxed run", "M0 Step 5: run results say where they come from");
  assert.doesNotMatch(job.answer, /TypeError/, "no invented error");
  assert.doesNotMatch(job.answer, /fixed/i, "no unchecked 'fixed' claim");
  assert.doesNotMatch(job.summary, /fixed|great job/i, "she doesn't SAY it's fixed either");
  assert.equal(job.notes.length, 2);
});

test("regression (e2e bug): the evidence is announced AFTER job-start, so the window doesn't hide it", async (t) => {
  const { mentor, events, write } = await setup(t);
  const file = write("lessons/01-hello/hello.js", HELLO_WITH_PRINT);
  await mentor.reviewFile(file);
  const order = events.map((e) => e.type).filter((type) => ["checking", "job-start", "evidence", "job-done"].includes(type));
  assert.deepEqual(order, ["checking", "job-start", "evidence", "job-done"]);
});

test("regression: 👀 Look can't invent a terminal error that isn't on the screen", async (t) => {
  const screenLines = ["// Task 1: print \"Hello, CODE_HERO!\"", "const a = \"Hello, CODE_HERO!\";", "print(a);"];
  const { mentor, done } = await setup(t, {}, {
    captureScreen: async () => ({ imageBase64: "iVBORw0KGgo=", lines: screenLines }),
  });
  fake.respond = () => INCIDENT_0613_ANSWER;
  assert.equal((await mentor.lookAtScreen()).status, "done");
  const job = done().at(-1);
  assert.doesNotMatch(job.answer, /TypeError/);
  assert.doesNotMatch(job.summary, /fixed/i);
  const sent = fake.requests.filter((r) => r.path === "/api/chat").at(-1).body;
  assert.match(lastUserMessage(sent), /print\(a\);/, "the OCR text was given to the AI");
});

test("honesty: 'I fixed it, right?' is never confirmed while the real check still fails", async (t) => {
  const { mentor, write, done } = await setup(t);
  write("lessons/01-hello/hello.js", HELLO_WITH_PRINT);
  fake.respond = () => "Yes! It works now. Great job! The print line is fine.\nSAY: You've fixed it. Great job!";
  await mentor.ask("I fixed it, it works now right?");
  const job = done().at(-1);
  assert.doesNotMatch(job.answer, /works now/i);
  assert.doesNotMatch(job.summary, /fixed/i);
  assert.ok(job.notes.some((n) => /fixed or working/.test(n)));
});

test("honesty: when the code really runs, saying it works is allowed", async (t) => {
  const { mentor, write, done } = await setup(t);
  const file = write("lessons/01-hello/ok.js", 'console.log("Hello, CODE_HERO!");\n');
  fake.respond = () => "GOOD: It runs.\nFIX: Nothing major\nHINT: Try Task 2.\nTEST IT: Change the text.\nSAY: It works now. Nice!";
  await mentor.reviewFile(file);
  const job = done().at(-1);
  assert.equal(job.evidence.status, "ok");
  assert.equal(job.summary, "It works now. Nice!");
  assert.deepEqual(job.notes, []);
});

test("Learning Mode hides a long solution; Engineering Mode keeps it and syntax-checks it", async (t) => {
  const { mentor, write, done } = await setup(t);
  const file = write("lessons/01-hello/greet.js", "function greet(name) {\n  console.log('Hi ' + name);\n}\ngreet('A');\n");
  const solution = "```js\nfunction greet(name) {\n  return `Hi ${name}`;\n}\nconsole.log(greet('A'));\n```";

  fake.respond = () => `GOOD: ok\nFIX: Line 2: it prints instead of returning.\nHINT: Like this:\n${solution}\nSAY: Try returning.`;
  mentor.state.lastFile = file; // D1 (M2 Step 1): a save makes it the current file (the file watcher does this for real)
  await mentor.reviewFile(file);
  let job = done().at(-1);
  assert.equal(job.reviewMode, "learning");
  assert.doesNotMatch(job.answer, /return `Hi/);
  assert.match(job.answer, /Code hidden in Learning Mode/);
  assert.equal(job.fixLine, 2);

  fake.respond = (body) => {
    assert.match(lastUserMessage(body), /### C\. Senior engineer's implementation/);
    return `### A. Your current code\nIt prints a greeting.\n### B. Review\n- [Incorrect] Line 2: prints instead of returning.\n### C. Senior engineer's implementation\n${solution}\n### D. Explanation of changes\nReturn makes it reusable.\n### E. Alternative approaches\nNot needed here.\n### F. Practical exercise\nAdd a default name.\nSAY: Returning makes the function reusable.`;
  };
  await mentor.fullReview(); // works even though the mode is still Learning
  job = done().at(-1);
  assert.equal(job.reviewMode, "engineering");
  assert.equal(mentor.state.reviewMode, "learning", "Full review doesn't change your mode");
  assert.match(job.engineering.code.code, /return `Hi \$\{name\}`/);
  assert.equal(job.implementationCheck.ok, true);
  assert.equal(job.engineering.exercise, "Add a default name.");
  assert.equal(job.summary, "Returning makes the function reusable.");
});

test("Engineering Mode flags Kiritan's own broken code instead of presenting it as correct", async (t) => {
  const { mentor, write, done } = await setup(t, { reviewMode: "engineering" });
  const file = write("lessons/01-hello/greet.js", "const a = 1;\nconsole.log(a);\n");
  mentor.state.lastFile = file; // D1 (M2 Step 1): saved this session, so it's the file to review
  fake.respond = () => "### A. Your current code\nPrints 1.\n### B. Review\n- [Optional] Fine.\n### C. Senior engineer's implementation\n```js\nfunction (a {\n```\n### D. Explanation of changes\n-\n### E. Alternative approaches\nNot needed here.\n### F. Practical exercise\nNone.\nSAY: Done.";
  await mentor.reviewLast();
  const job = done().at(-1);
  assert.equal(job.implementationCheck.ok, false);
  assert.match(job.implementationCheck.label, /syntax error/);
});

test("regression (benchmark): a 'senior implementation' that still uses print() is flagged as crashing", async (t) => {
  const { mentor, write, done } = await setup(t);
  mentor.state.lastFile = write("lessons/01-hello/hello.js", HELLO_WITH_PRINT); // D1 (M2 Step 1): saved this session
  fake.respond = () => "### A. Your current code\nPrints things.\n### B. Review\n- [Optional] Use better names.\n### C. Senior engineer's implementation\n```js\nconst greeting = \"Hello, CODE_HERO!\";\nprint(greeting);\n```\n### D. Explanation of changes\nRenamed a.\n### E. Alternative approaches\nNot needed here.\n### F. Practical exercise\nNone.\nSAY: Better names help.";
  await mentor.fullReview();
  const job = done().at(-1);
  assert.equal(job.implementationCheck.ok, false);
  assert.match(job.implementationCheck.label, /crashed when run \(ReferenceError: print is not defined\)/);
});

test("review on save still works, and saving the same content twice doesn't review twice", async (t) => {
  const { mentor, write, done, root } = await setup(t);
  mentor.startWatching();
  await sleep(100);
  const file = write("lessons/02/app.js", "const total = 1 + 2;\nconsole.log(total);\n");
  await waitFor(() => done().length === 1, 8000, "the auto review");
  assert.equal(done()[0].title, "Reviewing lessons/02/app.js");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8")); // same content again
  await sleep(800);
  assert.equal(done().length, 1);
  assert.ok(fs.existsSync(path.join(root, "logs", "activity.jsonl")));
  assert.equal(mentor.todayStats().reviews, 1);
});

test("deleting a watched folder doesn't crash the app", async (t) => {
  const { mentor, events, write, root } = await setup(t);
  write("lessons/x/a.js", "const a = 1;\n");
  mentor.startWatching();
  await sleep(100);
  try {
    fs.rmSync(path.join(root, "lessons"), { recursive: true, force: true, maxRetries: 5 });
  } catch (err) {
    t.skip(`Windows wouldn't delete the folder during the test (${err.code})`);
    return;
  }
  await sleep(500);
  // Still alive and still answering:
  assert.equal((await mentor.ask("still ok?")).status, "done");
  const warned = events.some((e) => e.type === "info" && /Stopped watching lessons/.test(e.data.message));
  assert.ok(warned || mentor.watchers.size === 1, "either the error was handled, or the watcher survived");
});

test("config: overrides and group settings merge, and MENTOR_OLLAMA_URL wins", () => {
  const config = loadConfig({ verify: { timeoutSeconds: 2 } }, { file: null });
  assert.equal(config.verify.timeoutSeconds, 2);
  assert.equal(config.verify.runLessonFiles, true);
  assert.equal(config.reviewMode, "learning");
  process.env.MENTOR_OLLAMA_URL = "http://127.0.0.1:9";
  try {
    assert.equal(loadConfig({}, { file: null }).ollamaUrl, "http://127.0.0.1:9");
  } finally {
    delete process.env.MENTOR_OLLAMA_URL;
  }
});
