// Phase 4.5: Groq as the main brain, Ollama as the backup. Uses a fake Groq and a fake Ollama (offline).
// M1 Step 3: Groq now answers ONLY general questions you mark "no code" (mentor.ask(q, { general: true })). These
// tests check Groq's behavior through that path; normal questions, reviews and code stay on this laptop.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig, LOCAL_ONLY_KINDS } from "../core.js";
import { readApiKey, parseDuration, cloudMaxTokens, fitMaxTokens, createGroq, CloudError } from "../cloud.js";
import { runSnippet } from "../verify.js";
import { startFakeOllama } from "./helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "./helpers/fake-groq.js";
import { waitFor, sleep } from "./helpers/mentor-setup.js";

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

// A Mentor with a temporary .env holding the fake key, talking to the fake Groq and fake Ollama.
async function setup(t, { overrides = {}, deps = {}, key = FAKE_KEY, start = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-cloud-test-"));
  fs.writeFileSync(path.join(root, "PROGRESS.md"), "**Current phase:** 1 (JavaScript basics)\n");
  const envFile = path.join(root, ".env");
  fs.writeFileSync(envFile, key ? `# test key\nGROQ_API_KEY=${key}\n` : "");
  groq.requests.length = 0;
  groq.fail = null;
  groq.reasoning = "";
  groq.chunkDelayMs = 0;
  groq.respond = () => "GOOD: Clear names.\nFIX: Line 2: nothing major.\nHINT: Keep going.\nTEST IT: Try an empty name.\nSAY: Groq says nice work.";
  ollama.requests.length = 0;
  ollama.chunkDelayMs = 0;
  ollama.respond = () => "GOOD: ok.\nFIX: Nothing.\nHINT: Keep going.\nTEST IT: Try it.\nSAY: Local model answer.";
  const config = loadConfig({ ollamaUrl: ollama.url, watchFolders: ["lessons"], ...overrides, cloud: { url: groq.url, ...(overrides.cloud ?? {}) } }, { file: null });
  const mentor = new Mentor({ config, root, logDir: path.join(root, "logs"), deps, envFile });
  const events = [];
  const emit = mentor.emit.bind(mentor);
  mentor.emit = (type, data) => {
    events.push({ type, data });
    return emit(type, data);
  };
  if (start) await mentor.start({ watch: false, warmUp: false });
  t.after(async () => {
    await mentor.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const done = () => events.filter((e) => e.type === "job-done").map((e) => e.data);
  const groqChats = () => groq.requests.filter((r) => r.path.endsWith("/chat/completions"));
  const ollamaChats = () => ollama.requests.filter((r) => r.path === "/api/chat");
  return { mentor, events, done, root, groqChats, ollamaChats };
}

test("the key: read from .env only, placeholder ignored, never put in process.env or visible to lesson code", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-env-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, "GROQ_API_KEY=your-key-here\n");
  assert.equal(readApiKey(file), null, "the example placeholder is not a key");
  fs.writeFileSync(file, `OTHER=1\nGROQ_API_KEY=${FAKE_KEY}\n`);
  assert.equal(readApiKey(file), FAKE_KEY);
  assert.equal(readApiKey(path.join(dir, "missing.env")), null);

  assert.ok(process.env.NODE_TEST_CONTEXT, "tests run under node --test, so the real mentor/.env is never read");
  const { mentor } = await setup(t);
  assert.ok(mentor.cloud, "the fake key turned the cloud brain on");
  assert.equal(process.env.GROQ_API_KEY, undefined, "the key is not in process.env");
  // Any program Kiritan starts (your lesson file, exercise tests) inherits process.env, so it can't see the key.
  const seen = execFileSync(process.execPath, ["-e", 'console.log(process.env.GROQ_API_KEY ?? "no key here")']).toString();
  assert.match(seen, /no key here/, "code Kiritan runs can't read the key");
  assert.equal((await runSnippet("console.log(1)", { timeoutMs: 5000, sandbox: mentor.sandbox })).ran, true);
  // M0 Step 5: code really runs in the sandbox, whose environment is built from scratch: no key there either.
  const inSandbox = await mentor.sandbox.run({ files: [{ path: "k.js", content: 'console.log(process.env.GROQ_API_KEY ?? "no key in the sandbox")' }], args: ["k.js"] });
  assert.equal(inSandbox.output, "no key in the sandbox");
});

test("a general question you mark 'no code' goes to Groq: it streams, is labeled, usage is counted; a normal question stays local", async (t) => {
  const { mentor, events, done, root, groqChats, ollamaChats } = await setup(t);
  assert.ok(events.some((e) => e.type === "info" && /Groq \(gpt-oss-120b\) is ready for general questions you mark "no code"\. Your code, files, terminal and screen always stay on this laptop/.test(e.data.message)), "start says what Groq is for (M1 Step 3: no longer the 'main brain')");
  mentor.ask("what is a loop?", { general: true });
  await waitFor(() => done().length === 1, 5000, "answer");
  const job = done()[0];
  assert.equal(job.brain, "cloud");
  assert.equal(job.model, "☁ gpt-oss-120b");
  assert.match(job.summary, /Groq says nice work/);
  assert.equal(groqChats().length, 1);
  assert.equal(ollamaChats().length, 0, "the local model wasn't used");
  assert.ok(events.filter((e) => e.type === "token").length > 1, "the answer streamed in pieces");
  assert.equal(groqChats()[0].body.reasoning_effort, "low", "everyday mode thinks quickly");
  assert.ok(groqChats()[0].body.max_completion_tokens >= 2048, "reasoning models get room to think");
  // M1 Step 5: local usage per provider (was logs/cloud-usage.json and a "cloud-usage" event, Groq only).
  const store = JSON.parse(fs.readFileSync(path.join(root, "logs", "provider-usage.json"), "utf8"));
  const usage = Object.values(store.days)[0].groq;
  assert.equal(usage.requests, 1);
  assert.equal(usage.tokens.reportedPrompt + usage.tokens.reportedCompletion, 160, "Groq's own numbers, stored as reported");
  assert.equal(usage.tokens.estimatedPrompt + usage.tokens.estimatedCompletion, 0, "nothing estimated: Groq reported them");
  assert.equal(usage.limits.requestsLeftToday, 999);
  const summary = events.filter((e) => e.type === "provider-usage").at(-1).data.cloud;
  assert.deepEqual([summary.requests, summary.reportedTokens, summary.requestsLeftToday, summary.requestsPerDay], [1, 160, 999, 1000]);

  mentor.toggleMode();
  mentor.ask("explain closures deeply", { general: true });
  await waitFor(() => done().length === 2, 5000, "senior answer");
  assert.equal(groqChats()[1].body.reasoning_effort, "high", "Senior mode makes Groq think harder (no extra download)");

  // M1 Step 3: the same question NOT marked general includes your open file, so it never leaves the laptop.
  mentor.ask("what is a loop?");
  await waitFor(() => done().length === 3, 5000, "local answer");
  assert.equal(done()[2].brain, "local");
  assert.equal(groqChats().length, 2, "Groq got nothing more");
});

test("privacy: screen text (Look and screen watch) never goes to Groq; a general question does", async (t) => {
  const SCREEN_MARKER = "SCREEN_ONLY_TEXT_bank_balance_42";
  const deps = { captureScreen: async () => ({ imageBase64: "iVBORw0KGgo=", lines: [`TypeError: x is not a function ${SCREEN_MARKER}`] }) };
  const { mentor, done, groqChats, ollamaChats } = await setup(t, { deps });
  assert.deepEqual([...LOCAL_ONLY_KINDS].sort(), ["screenshot", "watch"]);

  mentor.lookAtScreen({ countdown: 0 });
  await waitFor(() => done().length === 1, 5000, "look");
  mentor.enqueue({ type: "watch", auto: true, errorText: `TypeError: x is not a function ${SCREEN_MARKER}`, screenText: SCREEN_MARKER, app: "Code", quiet: true });
  await waitFor(() => done().length === 2, 5000, "watch");
  mentor.ask("and now a general question", { general: true });
  await waitFor(() => done().length === 3, 5000, "question");

  assert.deepEqual(done().map((j) => j.brain), ["local", "local", "cloud"]);
  assert.equal(ollamaChats().length, 2, "both screen jobs were answered on this laptop");
  assert.equal(groqChats().length, 1, "only the general question went to Groq");
  assert.ok(!JSON.stringify(groq.requests).includes(SCREEN_MARKER), "the screen text never reached Groq, not even later as context");
});

test("free limit reached (429): the answer comes from Ollama, Groq pauses, then comes back", async (t) => {
  const { mentor, done, events, groqChats, ollamaChats } = await setup(t);
  groq.fail = { status: 429, retryAfter: "30", message: "Rate limit reached for requests per day" };
  mentor.ask("first question", { general: true });
  await waitFor(() => done().length === 1, 5000, "fallback answer");
  assert.equal(done()[0].brain, "local");
  assert.match(done()[0].summary, /Local model answer/);
  assert.ok(done()[0].notes.some((n) => /free limit is reached \(back in about 30 s\)/.test(n)), "the window says why");
  assert.ok(events.some((e) => e.type === "info" && /free limit/.test(e.data.message)));
  assert.ok(events.some((e) => e.type === "job-reset" && e.data.model === "gemma3:4b"), "regression (window test): the label switches to the local model even when Groq failed before answering");
  const status = mentor.status().brain;
  assert.ok(status.pausedForSeconds > 25 && status.pausedForSeconds <= 30, `paused ${status.pausedForSeconds}s`);

  groq.fail = null;
  mentor.ask("second question", { general: true });
  await waitFor(() => done().length === 2, 5000, "second answer");
  assert.equal(groqChats().length, 1, "while paused, Groq isn't even asked");
  assert.equal(ollamaChats().length, 2);

  mentor.cloudState.pausedUntil = 0; // the 30 seconds are over
  mentor.ask("third question", { general: true });
  await waitFor(() => done().length === 3, 5000, "third answer");
  assert.equal(done()[2].brain, "cloud", "Groq is used again after the pause");
});

test("connection breaks halfway: the half answer is thrown away and the local model answers cleanly", async (t) => {
  const { mentor, done, events } = await setup(t);
  groq.respond = () => "GOOD: This Groq answer will be cut off in the middle of a sentence...";
  groq.fail = { midStream: true };
  groq.chunkDelayMs = 10; // so some pieces really arrive before the break
  mentor.ask("question", { general: true });
  await waitFor(() => done().length === 1, 5000, "answer");
  const job = done()[0];
  assert.equal(job.brain, "local");
  assert.doesNotMatch(job.answer, /cut off/, "no mix of two answers");
  const reset = events.findIndex((e) => e.type === "job-reset");
  assert.ok(reset > 0, "the window was told to clear the half answer");
  assert.deepEqual(events[reset].data, { model: "gemma3:4b", hadPartial: true });
  assert.ok(events.slice(0, reset).some((e) => e.type === "token"), "tokens had already arrived before the break");
});

test("a wrong key switches Groq off with a clear message; Kiritan keeps working locally", async (t) => {
  const { mentor, done, events, groqChats } = await setup(t, { key: "gsk_wrong_key_000" });
  assert.match(mentor.status().brain.disabledReason, /key isn't valid/);
  assert.ok(events.some((e) => e.type === "info" && /key isn't valid/.test(e.data.message)));
  // M1 Step 3: a GENERAL question, the only kind that would go to Groq, so the bad key is what keeps it local.
  mentor.ask("question", { general: true });
  await waitFor(() => done().length === 1, 5000, "answer");
  assert.equal(done()[0].brain, "local");
  assert.equal(groqChats().length, 0, "no chat requests with a known-bad key");
});

test("Groq too slow: after the time limit the local model answers", async (t) => {
  const { mentor, done } = await setup(t, { overrides: { cloud: { timeoutSeconds: 0.5 } } });
  groq.fail = { hang: true };
  const started = Date.now();
  mentor.ask("question", { general: true });
  await waitFor(() => done().length === 1, 5000, "answer");
  assert.equal(done()[0].brain, "local");
  assert.ok(done()[0].notes.some((n) => /took too long/.test(n)));
  assert.ok(Date.now() - started < 3000);
});

test("Stop cancels a Groq answer in under a second, closes the request, and does NOT fall back", async (t) => {
  const { mentor, events, ollamaChats } = await setup(t);
  groq.respond = () => "GOOD: ".padEnd(4000, "long answer ");
  groq.chunkDelayMs = 30;
  mentor.ask("write a very long answer", { general: true });
  await waitFor(() => events.some((e) => e.type === "token"), 5000, "streaming");
  const abortedBefore = groq.aborted;
  const t0 = Date.now();
  mentor.stop();
  await waitFor(() => events.some((e) => e.type === "job-cancelled"), 2000, "cancelled");
  assert.ok(Date.now() - t0 < 1000, "cancelled quickly");
  await sleep(300);
  assert.ok(groq.aborted > abortedBefore, "the connection to Groq was closed (it stops generating)");
  assert.equal(ollamaChats().length, 0, "Stop means stop: no local answer either");
  assert.ok(!events.some((e) => e.type === "job-done"), "a cancelled answer is never finished or spoken");
});

test("the key never appears in events, logs, or error messages (even if Groq echoes it)", async (t) => {
  const { mentor, done, events, root } = await setup(t);
  groq.fail = { status: 400, message: `Bad request from key ${FAKE_KEY}` };
  mentor.ask("question", { general: true }); // M1 Step 3: a general question, so Groq really answers (and echoes the key)
  await waitFor(() => done().length === 1, 5000, "answer");
  groq.fail = null;
  mentor.ask("another question", { general: true });
  await waitFor(() => done().length === 2, 5000, "answer 2");
  assert.ok(!JSON.stringify(events).includes(FAKE_KEY), "not in anything sent to the window");
  // Every file in every subfolder, including the audit log (M0 Step 3), once its background writes are done.
  await mentor.audit.flush();
  const logDir = path.join(root, "logs");
  const read = (f) => { try { return fs.statSync(f).isFile() ? fs.readFileSync(f, "utf8") : ""; } catch { return ""; } };
  const logs = fs.readdirSync(logDir, { recursive: true }).map((rel) => read(path.join(logDir, rel))).join("\n");
  assert.match(logs, /"type":"ai\.request"/, "the audit log was read too");
  assert.ok(!logs.includes(FAKE_KEY), "not in any log file");
  groq.fail = { status: 400, message: `echo ${FAKE_KEY}` };
  await assert.rejects(createGroq({ apiKey: FAKE_KEY, url: groq.url }).chat({ model: "m", messages: [] }),
    (err) => err instanceof CloudError && err.message.includes("[key hidden]") && !err.message.includes(FAKE_KEY));
  groq.fail = null;
});

test("Ollama not running: Groq still answers general questions; code questions and screen reading explain why they need Ollama", async (t) => {
  const deps = { captureScreen: async () => ({ imageBase64: "iVBORw0KGgo=", lines: ["hello"] }) };
  const { mentor, done, events } = await setup(t, { overrides: { ollamaUrl: "http://127.0.0.1:9" }, deps });
  assert.equal(mentor.localAvailable, false);
  assert.ok(events.some((e) => e.type === "info" && /only general questions you mark "no code" can be answered \(by Groq\)/.test(e.data.message)));
  assert.ok(events.some((e) => e.type === "ready"), "Kiritan still starts");
  mentor.ask("question", { general: true });
  await waitFor(() => done().length === 1, 5000, "answer");
  assert.equal(done()[0].brain, "cloud");
  mentor.enqueue({ type: "watch", auto: true, errorText: "TypeError: x", screenText: "x", app: "Code", quiet: true });
  await waitFor(() => events.some((e) => e.type === "job-error"), 5000, "error");
  assert.match(events.find((e) => e.type === "job-error").data.message, /screen text never goes to the cloud/);
  // M1 Step 3: a normal question includes your code, so it waits for Ollama instead of going to Groq.
  mentor.ask("why does my code fail?");
  await waitFor(() => events.filter((e) => e.type === "job-error").length === 2, 5000, "second error");
  assert.match(events.filter((e) => e.type === "job-error")[1].data.message, /includes your code or project, so it stays on this laptop, and Ollama isn't running/);
});

test("Groq's answers are fact-checked too, and its hidden reasoning is never shown", async (t) => {
  const { mentor, done } = await setup(t);
  groq.reasoning = "SECRET_REASONING the user probably wants...";
  groq.respond = () => "<think>more SECRET_REASONING</think>GOOD: You fixed it, it works now!\nFIX: Nothing.\nHINT: Keep going.\nTEST IT: Run it.\nSAY: You fixed it!";
  // M1 Step 3: a GENERAL question, so this really checks Groq's answer (a normal question now stays local, and
  // these checks would pass without Groq answering at all: a false positive, found while updating this test).
  mentor.ask("did I fix it?", { general: true });
  await waitFor(() => done().length === 1, 5000, "answer");
  const job = done()[0];
  assert.equal(job.brain, "cloud", "Groq really answered");
  assert.doesNotMatch(job.answer, /SECRET_REASONING|<think>/);
  assert.doesNotMatch(job.answer, /You fixed it/, "an unchecked 'fixed' claim is removed, like with every model");
});

test("helpers: Groq's time formats, and token room for reasoning models", () => {
  assert.equal(parseDuration("2m59.56s"), 179.56);
  assert.equal(parseDuration("7.66s"), 7.66);
  assert.equal(parseDuration("1h2m"), 3720);
  assert.equal(parseDuration("30"), 30);
  assert.equal(parseDuration(null), null);
  assert.equal(cloudMaxTokens(500), 2048);
  assert.equal(cloudMaxTokens(2000), 4000);
  assert.equal(cloudMaxTokens(500, { engineering: true }), 4096);
  // Groq's real free limit is 8,000 tokens per minute (measured 2026-11-13): big requests must fit inside it.
  const big = [{ role: "user", content: "x".repeat(14000) }]; // about 4,000 tokens of question
  assert.ok(fitMaxTokens(big, 4096, 8000) + 4000 <= 8000, "question + answer room fit in one minute's limit");
  assert.equal(fitMaxTokens([{ role: "user", content: "hi" }], 4096, 8000), 4096, "small questions keep the full room");
  assert.equal(fitMaxTokens(big, 4096, null), 4096, "unknown limit: unchanged");
  assert.equal(fitMaxTokens([{ role: "user", content: "x".repeat(40000) }], 4096, 8000), 1024, "never below 1,024 (room to think and answer)");
});
