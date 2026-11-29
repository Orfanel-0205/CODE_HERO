// M1 Step 4: reliability. Retries (temporary failures only, at most 2, never after the first streamed piece, Stop
// wins), rate-limit pauses, the circuit breaker, free health checks, HTTP 402 switches the provider off, Ollama's
// timeouts, and the learner's rule: the destination shown before sending is an upper limit.
// Fake-only: injected clocks, schedulers and sleeps (nothing really waits), fake Groq and fake Ollama on 127.0.0.1.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig } from "../core.js";
import { isRetryable, retryDelayMs, withRetries, abortableSleep } from "../providers/reliability.js";
import { newHealthState, recordFailure, recordSuccess, recordLimits, limitProblem, healthCheckPassed, isProbe, HealthMonitor, HEALTH_DEFAULTS } from "../providers/health.js";
import { generalQuestionMessages } from "../prompts.js";
import { CloudError } from "../providers/errors.js";
import { createOllama } from "../providers/ollama.js";
import { startFakeOllama } from "./helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "./helpers/fake-groq.js";
import { waitFor } from "./helpers/mentor-setup.js";

const err = (reason, extra = {}) => new CloudError("x", { reason, ...extra });

// ---------------- Unit: retries ----------------

test("retry rules: only temporary failures, never after a streamed piece, never Stop, 402, auth, timeouts or long waits", () => {
  assert.equal(isRetryable(err("network")), true);
  assert.equal(isRetryable(err("server")), true);
  assert.equal(isRetryable(err("rate-limit", { retryAfterSeconds: 3 })), true, "a short rate limit");
  assert.equal(isRetryable(err("rate-limit", { retryAfterSeconds: 30 })), false, "a long one pauses instead");
  assert.equal(isRetryable(err("rate-limit")), false, "no retry-after: unknown wait, don't retry");
  for (const reason of ["timeout", "auth", "payment-required", "bad-request", "too-large"]) assert.equal(isRetryable(err(reason)), false, reason);
  assert.equal(isRetryable(err("network"), { streamed: true }), false, "after the first piece: never (it would double the answer)");
  assert.equal(isRetryable(Object.assign(new Error("Cancelled"), { name: "AbortError" })), false, "Stop");
});

test("backoff: exponential with full jitter, capped, and never shorter than the provider's retry-after", () => {
  assert.equal(retryDelayMs(0, { baseMs: 500, maxMs: 4000, random: () => 1 }), 500);
  assert.equal(retryDelayMs(1, { baseMs: 500, maxMs: 4000, random: () => 1 }), 1000);
  assert.equal(retryDelayMs(5, { baseMs: 500, maxMs: 4000, random: () => 1 }), 4000, "capped");
  assert.equal(retryDelayMs(1, { baseMs: 500, maxMs: 4000, random: () => 0 }), 0, "full jitter can be 0");
  assert.equal(retryDelayMs(0, { baseMs: 500, maxMs: 4000, random: () => 0, retryAfterSeconds: 2.5 }), 2500, "the provider's retry-after wins");
});

test("withRetries: at most 2 retries; a success stops it; a failure after a streamed piece is not retried", async () => {
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  let calls = 0;
  const flaky = await withRetries(async () => { calls++; if (calls < 3) throw err("server"); return "ok"; }, { sleep, random: () => 0.5 });
  assert.equal(flaky, "ok");
  assert.equal(calls, 3);
  assert.equal(waits.length, 2);

  calls = 0;
  await assert.rejects(withRetries(async () => { calls++; throw err("network"); }, { sleep }), (e) => e.reason === "network");
  assert.equal(calls, 3, "1 attempt + 2 retries, then it gives up");

  calls = 0;
  await assert.rejects(withRetries(async (attempt) => { calls++; attempt.streamed = true; throw err("network"); }, { sleep }));
  assert.equal(calls, 1, "a piece had arrived: no retry");

  calls = 0;
  await assert.rejects(withRetries(async () => { calls++; throw err("payment-required"); }, { sleep }));
  assert.equal(calls, 1, "402 is never retried");
});

test("Stop wins: a wait between retries ends at once with an AbortError, and no more attempts are made", async () => {
  const stop = new AbortController();
  let calls = 0;
  const started = Date.now();
  const pending = withRetries(async () => { calls++; throw err("server"); }, { signal: stop.signal, baseMs: 60_000, maxMs: 60_000, random: () => 1 });
  setTimeout(() => stop.abort(), 20);
  await assert.rejects(pending, (e) => e.name === "AbortError");
  assert.ok(Date.now() - started < 1000, "it didn't wait the 60 s");
  assert.equal(calls, 1);
  await assert.rejects(abortableSleep(10, AbortSignal.abort()), (e) => e.name === "AbortError", "already stopped: no wait at all");
});

// ---------------- Unit: health, the circuit breaker, limits ----------------

test("after a failed request: switched off (key, 402), paused (rate limit), or the circuit opens (doubling, capped)", () => {
  const s = newHealthState();
  assert.equal(recordFailure(s, err("server"), { now: 0, label: "Groq" }), "circuit-open");
  assert.equal(s.pausedUntil, 60_000);
  recordFailure(s, err("network"), { now: 0 });
  assert.equal(s.pausedUntil, 120_000, "doubled");
  for (let i = 0; i < 10; i++) recordFailure(s, err("timeout"), { now: 0 });
  assert.equal(s.pausedUntil, 600_000, "capped at 10 min");
  recordSuccess(s);
  assert.deepEqual([s.pausedUntil, s.openCount], [0, 0], "a success closes the circuit");

  const r = newHealthState();
  assert.equal(recordFailure(r, err("rate-limit", { retryAfterSeconds: 30 }), { now: 0 }), "paused");
  assert.equal(r.pausedUntil, 30_000);
  recordSuccess(r);
  assert.equal(r.pausedUntil, 30_000, "a success elsewhere doesn't lift a rate-limit pause");
  recordFailure(r, err("rate-limit", { retryAfterSeconds: 500_000 }), { now: 0 });
  assert.equal(r.pausedUntil, HEALTH_DEFAULTS.maxPauseSeconds * 1000, "at most 24 h");

  const p = newHealthState();
  assert.equal(recordFailure(p, err("payment-required"), { now: 0, label: "Groq" }), "disabled");
  assert.match(p.disabledReason, /asked for payment \(HTTP 402\)\. Kiritan never pays/);
  const k = newHealthState();
  recordFailure(k, err("auth"), { label: "Groq" });
  assert.equal(k.disabledReason, "The Groq key isn't valid. Check mentor/.env, then restart Kiritan.", "the same words as before Step 4");
  assert.equal(recordFailure(newHealthState(), err("bad-request")), "none", "a bad request only affects itself");
});

test("check 1 (unit): a passing health check ends a circuit pause at most ONCE per streak and never resets the backoff", () => {
  const s = newHealthState();
  recordFailure(s, err("server"), { now: 0 });
  assert.equal(isProbe(s), true, "after an outage the next request is a probe");
  assert.equal(healthCheckPassed(s), true, "the first passing check ends the pause early");
  assert.deepEqual([s.pausedUntil, s.openCount], [0, 1], "...but the backoff is kept");
  recordFailure(s, err("server"), { now: 0 });
  assert.equal(s.pausedUntil, 120_000, "the probe failed: doubled, not back to 60 s");
  assert.equal(healthCheckPassed(s), false, "a second passing check can't shorten this streak again");
  assert.equal(s.pausedUntil, 120_000);
  recordSuccess(s);
  assert.deepEqual([s.openCount, s.earlyProbeUsed, isProbe(s)], [0, false, false], "only a working chat answer resets it all");
  const rate = newHealthState();
  recordFailure(rate, err("rate-limit", { retryAfterSeconds: 30 }), { now: 0 });
  assert.equal(healthCheckPassed(rate), false, "a rate-limit pause is never ended by a health check");
  const off = newHealthState();
  recordFailure(off, err("payment-required"), { label: "Groq" });
  assert.equal(healthCheckPassed(off), false);
  recordSuccess(off);
  assert.match(off.disabledReason, /402/, "nothing in health.js ever clears 'switched off'");
});

test("proactive limits: a request the provider already said it would refuse isn't sent; the limit expires with time", () => {
  const s = newHealthState();
  recordLimits(s, { requestsLeftToday: 0, requestsResetSeconds: 600, tokensLeftThisMinute: 5000, tokensResetSeconds: 7 }, { now: 0 });
  assert.deepEqual(limitProblem(s, { now: 1000 }), { reason: "daily-limit", seconds: 599 });
  assert.equal(s.pausedUntil, 600_000);
  assert.equal(limitProblem(s, { now: 700_000 }), null, "after the reset time it may be tried again");

  const m = newHealthState();
  recordLimits(m, { requestsLeftToday: 500, tokensLeftThisMinute: 800, tokensResetSeconds: 7 }, { now: 0 });
  assert.equal(limitProblem(m, { neededTokens: 600, now: 0 }), null, "enough tokens left");
  assert.equal(limitProblem(m, { neededTokens: 2000, now: 1000 }).reason, "minute-limit");
  assert.equal(m.pausedUntil, 7000);
  assert.equal(limitProblem(newHealthState(), { neededTokens: 99_999 }), null, "no limits known yet: no guess");
});

test("health monitor: checks only while down, backs off 60 s → 10 min, stops at the first success or on stop()", async () => {
  const delays = [];
  let run = null;
  const schedule = (fn, ms) => { delays.push(ms); run = fn; return () => { run = null; }; };
  let healthyAfter = 4;
  let healthy = 0;
  const monitor = new HealthMonitor({ schedule, check: async () => --healthyAfter <= 0, onHealthy: () => healthy++ });
  monitor.start();
  monitor.start(); // a second start doesn't add a second timer
  for (let i = 0; i < 4; i++) await run();
  assert.deepEqual(delays, [60_000, 120_000, 240_000, 480_000]);
  assert.equal(healthy, 1);
  assert.equal(monitor.running, false, "stopped after the success");

  const delays2 = [];
  const m2 = new HealthMonitor({ schedule: (fn, ms) => { delays2.push(ms); run = fn; return () => {}; }, check: async () => { throw new Error("down"); } });
  m2.start();
  for (let i = 0; i < 6; i++) await run();
  assert.equal(Math.max(...delays2), 600_000, "never more than 10 min apart");
  m2.stop();
  assert.equal(m2.running, false);
});

test("Ollama timeouts: nothing arrives in time → a clear error; the answer stops → a clear error; Stop stays a Stop", async () => {
  // A fake client: answers only when told to, and honors the abort signal like ai.chat does.
  const fakeClient = ({ firstPieceAfterMs = null }) => ({
    chat: ({ signal, onToken }) => new Promise((resolve, reject) => {
      if (firstPieceAfterMs != null) setTimeout(() => onToken("Hel"), firstPieceAfterMs);
      signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    }),
  });
  const silent = createOllama({ url: "http://127.0.0.1:9", client: fakeClient({}) });
  await assert.rejects(silent.chat({ model: "m", messages: [], firstTokenMs: 30 }), (e) => e.code === "OLLAMA_TIMEOUT" && /didn't start answering/.test(e.message) && e.name !== "AbortError");
  const stalls = createOllama({ url: "http://127.0.0.1:9", client: fakeClient({ firstPieceAfterMs: 5 }) });
  await assert.rejects(stalls.chat({ model: "m", messages: [], firstTokenMs: 1000, idleMs: 40 }), (e) => e.code === "OLLAMA_TIMEOUT" && /stopped answering/.test(e.message));
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 10);
  await assert.rejects(silent.chat({ model: "m", messages: [], firstTokenMs: 5000, signal: stop.signal }), (e) => e.name === "AbortError", "Stop isn't reported as a timeout");
});

// ---------------- core.js with fake Groq and fake Ollama ----------------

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

async function setup(t, { overrides = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-reliability-"));
  fs.writeFileSync(path.join(root, "PROGRESS.md"), "**Current phase:** 1 (JavaScript basics)\n");
  const envFile = path.join(root, ".env");
  fs.writeFileSync(envFile, `GROQ_API_KEY=${FAKE_KEY}\n`);
  groq.requests.length = 0;
  groq.fail = null;
  groq.limits = { requestsPerDay: 1000, requestsLeft: 999, tokensPerMinute: 8000, tokensLeft: 7000 };
  groq.respond = () => "A loop repeats code.\nSAY: A loop repeats code.";
  groq.chunkDelayMs = 0;
  ollama.requests.length = 0;
  ollama.respond = () => "GOOD: ok.\nFIX: Nothing.\nHINT: Keep going.\nTEST IT: Try it.\nSAY: Local answer.";
  const scheduled = [];
  const waits = [];
  const deps = {
    healthSchedule: (fn, ms) => { const job = { fn, ms, cancelled: false }; scheduled.push(job); return () => { job.cancelled = true; }; },
    sleep: async (ms) => { waits.push(ms); },
  };
  const config = loadConfig({ ollamaUrl: ollama.url, watchFolders: ["lessons"], ...overrides, cloud: { url: groq.url, ...(overrides.cloud ?? {}) } }, { file: null });
  const mentor = new Mentor({ config, root, logDir: path.join(root, "logs"), envFile, deps });
  const events = [];
  const emit = mentor.emit.bind(mentor);
  mentor.emit = (type, data) => { events.push({ type, data }); return emit(type, data); };
  await mentor.start({ watch: false, warmUp: false });
  t.after(async () => {
    await mentor.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const done = () => events.filter((e) => e.type === "job-done").map((e) => e.data);
  const groqChats = () => groq.requests.filter((r) => r.path.endsWith("/chat/completions")).length;
  // M1 Step 5: today's Groq numbers from the local per-provider store (was logs/cloud-usage.json).
  const usage = () => Object.values(JSON.parse(fs.readFileSync(path.join(root, "logs", "provider-usage.json"), "utf8")).days)[0].groq;
  const audit = async () => {
    await mentor.audit.flush();
    const dir = path.join(root, "logs", "audit");
    return fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl")).map((n) => fs.readFileSync(path.join(dir, n), "utf8")).join("").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  };
  const next = () => scheduled.filter((j) => !j.cancelled).at(-1);
  return { mentor, events, done, groqChats, usage, audit, scheduled, next, waits, root };
}

test("core: a 503 that clears up is retried (counted locally) and Groq answers; no fallback, no doubled answer", async (t) => {
  const { mentor, done, groqChats, usage, waits } = await setup(t);
  groq.respond = () => "MARKER-7Q appears once.\nSAY: Done.";
  let failures = 2;
  groq.fail = () => (failures-- > 0 ? { status: 503 } : null);
  await mentor.ask("what is a loop?", { general: true });
  assert.equal(done().at(-1).brain, "cloud");
  assert.equal(groqChats(), 3, "1 attempt + 2 retries");
  assert.equal(waits.length, 2, "it waited (backoff) before each retry");
  const u = usage();
  assert.deepEqual([u.requests, u.retries, u.fallbacks], [3, 2, 0], "every attempt counted locally (a retry uses quota too)");
  assert.equal(done().at(-1).answer.match(/MARKER-7Q/g).length, 1, "one answer, not two");
});

test("core: Groq keeps failing → after 2 retries Ollama answers, the circuit opens, and a FREE health check lets one probe through", async (t) => {
  const { mentor, done, groqChats, usage, next, events } = await setup(t);
  groq.fail = { status: 500 };
  await mentor.ask("what is a loop?", { general: true });
  assert.equal(done().at(-1).brain, "local", "the chain ends with Ollama");
  assert.equal(groqChats(), 3);
  const paused = mentor.status().brain.pausedForSeconds;
  assert.ok(paused > 55 && paused <= 60, `the circuit is open for 60 s (${paused})`);
  await mentor.ask("and what is an array?", { general: true });
  assert.equal(groqChats(), 3, "while it's open, Groq isn't asked at all");

  const check = next();
  assert.equal(check.ms, 60_000, "a health check is scheduled in 60 s");
  groq.fail = null;
  const modelChecksBefore = groq.requests.filter((r) => r.path.endsWith("/models")).length;
  const healthChecksBefore = usage().healthChecks; // (the start-up model-list check is counted too, since M1 Step 5)
  await check.fn();
  assert.equal(groq.requests.filter((r) => r.path.endsWith("/models")).length, modelChecksBefore + 1, "the check used the free model list...");
  assert.equal(groqChats(), 3, "...never a chat request");
  assert.equal(mentor.status().brain.pausedForSeconds, 0, "the pause ended early (half-open)");
  assert.equal(mentor.cloudState.openCount, 1, "but the backoff is kept until a real chat answer works");
  assert.ok(events.some((e) => e.type === "info" && /can be reached again/.test(e.data.message)));
  assert.equal(usage().healthChecks, healthChecksBefore + 1, "health checks are counted locally too");
  await mentor.ask("one more", { general: true });
  assert.equal(done().at(-1).brain, "cloud");
  assert.equal(groqChats(), 4, "the probe was one attempt");
  assert.equal(mentor.cloudState.openCount, 0, "the working chat answer closed the circuit");
});

test("check 1: a passing /models check doesn't reset the backoff while chat keeps failing (one early probe, single attempts, doubling)", async (t) => {
  const { mentor, groqChats, next, scheduled } = await setup(t);
  groq.fail = { status: 500 }; // chat fails; the fake's model list (GET /models) keeps working
  await mentor.ask("q1", { general: true });
  assert.equal(groqChats(), 3, "a normal request: 1 attempt + 2 retries");
  const paused = () => mentor.status().brain.pausedForSeconds;
  assert.ok(paused() > 55 && paused() <= 60);

  await next().fn(); // the health check passes (the model list works)
  assert.equal(paused(), 0, "it may end the pause early once");
  const checksScheduled = scheduled.length;
  await mentor.ask("q2", { general: true });
  assert.equal(groqChats(), 4, "the probe is ONE attempt, not 3");
  assert.ok(paused() > 115 && paused() <= 120, `doubled to 120 s, not back to 60 (${paused()})`);
  assert.equal(scheduled.length, checksScheduled, "no new health check: a passing model list can't shorten this streak again");

  mentor.cloudState.pausedUntil = 0; // the 120 s are over
  await mentor.ask("q3", { general: true });
  assert.equal(groqChats(), 5, "again one attempt");
  assert.ok(paused() > 235 && paused() <= 240, `doubled again to 240 s (${paused()})`);

  groq.fail = null; // chat works again
  mentor.cloudState.pausedUntil = 0;
  await mentor.ask("q4", { general: true });
  assert.equal(groqChats(), 6);
  assert.equal(mentor.cloudState.openCount, 0, "only a working chat answer resets the backoff");
  groq.fail = { status: 500 };
  await mentor.ask("q5", { general: true });
  assert.equal(groqChats(), 9, "a fresh streak: retries again (1 + 2)");
  assert.ok(paused() > 55 && paused() <= 60, "and back to 60 s");
});

test("check 3: after HTTP 402, nothing re-enables Groq in this session (health checks, pauses ending, forged routes)", async (t) => {
  const { mentor, groqChats, next } = await setup(t);
  groq.fail = { status: 500 };
  await mentor.ask("q1", { general: true }); // an outage first: the circuit opens and a health check waits
  const waiting = next();
  assert.equal(waiting.cancelled, false);
  groq.fail = { status: 402 };
  mentor.cloudState.pausedUntil = 0; // the outage pause is over
  await mentor.ask("q2", { general: true });
  assert.equal(groqChats(), 4, "the probe got the 402: no retry");
  assert.match(mentor.cloudState.disabledReason, /HTTP 402/);
  assert.equal(waiting.cancelled, true, "the waiting health check was cancelled");

  groq.fail = null; // Groq is fine again, and...
  await waiting.fn(); // ...even if that health check ran anyway (the model list works)
  assert.match(mentor.cloudState.disabledReason, /HTTP 402/, "still switched off");
  mentor.cloudState.pausedUntil = 0;
  mentor.cloudState.openCount = 0; // even with the outage state fully reset
  assert.equal(mentor.cloudReady(), false);
  const forged = { cloud: true, reason: "cloud", provider: "groq", privacy: "no-training", dataClass: "general", optIn: true };
  const answer = await mentor.askAI({ kind: "general", model: "gemma3:4b", messages: generalQuestionMessages({ question: "what is a loop?", ctx: mentor.context("gemma3:4b") }), route: forged });
  assert.equal(answer.brain, "local", "a route made before (or forged) is still answered locally");
  for (const q of ["q3", "q4", "q5"]) await mentor.ask(q, { general: true });
  assert.equal(groqChats(), 4, "no request ever reached Groq again");
  assert.match(mentor.previewRoute("hi", { general: true }).text, /switched off/);
});

test("core: a stream that breaks after the first word is NOT retried (it would double the answer): Ollama answers cleanly", async (t) => {
  const { mentor, done, groqChats, events } = await setup(t);
  groq.respond = () => "A loop repeats code until it is cut off in the middle...";
  groq.chunkDelayMs = 5;
  groq.fail = { midStream: true };
  await mentor.ask("what is a loop?", { general: true });
  assert.equal(groqChats(), 1, "exactly one request");
  assert.equal(done().at(-1).brain, "local");
  assert.ok(events.some((e) => e.type === "job-reset" && e.data.hadPartial === true), "the half answer was thrown away");
});

test("core: HTTP 402 switches Groq off at once (no retry, audited, announced); later general questions stay local", async (t) => {
  const { mentor, done, groqChats, events, audit } = await setup(t);
  groq.fail = { status: 402, message: "Payment required" };
  await mentor.ask("what is a loop?", { general: true });
  assert.equal(groqChats(), 1, "no retry: Kiritan never pays");
  assert.equal(done().at(-1).brain, "local");
  assert.match(mentor.status().brain.disabledReason, /asked for payment \(HTTP 402\)\. Kiritan never pays/);
  assert.ok(events.some((e) => e.type === "info" && /asked for payment/.test(e.data.message)));
  const disabled = (await audit()).filter((r) => r.type === "provider.disabled").map((r) => r.details ?? r);
  assert.deepEqual(disabled.map((d) => [d.provider, d.reason, d.status]), [["groq", "payment-required", 402]]);
  groq.fail = null;
  await mentor.ask("and an array?", { general: true });
  assert.equal(groqChats(), 1, "Groq is never asked again in this session");
  assert.match(mentor.previewRoute("hi", { general: true }).text, /switched off/);
});

test("core: a short 429 is retried after the provider's own wait; a long one pauses Groq without retrying", async (t) => {
  const { mentor, done, groqChats, waits } = await setup(t);
  let once = true;
  groq.fail = () => (once ? (once = false, { status: 429, retryAfter: "2" }) : null);
  await mentor.ask("what is a loop?", { general: true });
  assert.equal(done().at(-1).brain, "cloud");
  assert.equal(groqChats(), 2);
  assert.ok(waits[0] >= 2000, `it waited at least the 2 s Groq asked for (${waits[0]} ms)`);

  groq.fail = { status: 429, retryAfter: "90" };
  await mentor.ask("again", { general: true });
  assert.equal(groqChats(), 3, "a 90 s wait isn't retried");
  assert.equal(done().at(-1).brain, "local");
  assert.ok(mentor.status().brain.pausedForSeconds > 85);
});

test("core: when Groq's headers say 0 requests are left today, the next request isn't even sent", async (t) => {
  const { mentor, done, groqChats } = await setup(t);
  groq.limits = { requestsPerDay: 1000, requestsLeft: 0, tokensPerMinute: 8000, tokensLeft: 7000 };
  await mentor.ask("what is a loop?", { general: true });
  assert.equal(done().at(-1).brain, "cloud", "the last allowed request is answered");
  await mentor.ask("and an array?", { general: true });
  assert.equal(groqChats(), 1, "a request Groq would refuse isn't sent (no wasted quota)");
  assert.equal(done().at(-1).brain, "local");
  assert.ok(done().at(-1).notes.some((n) => /free limit is reached/.test(n)), "the window says why");
  const paused = mentor.status().brain.pausedForSeconds;
  assert.ok(paused > 80 && paused <= 87, `paused until the reset Groq reported (1m26.4s): ${paused}`);
});

test("core: Stop during the wait between retries cancels at once, with no fallback", async (t) => {
  const { mentor, events, groqChats } = await setup(t);
  mentor.retrySleep = (ms, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(Object.assign(new Error("Cancelled"), { name: "AbortError" })), { once: true }));
  groq.fail = { status: 503 };
  mentor.ask("what is a loop?", { general: true });
  await waitFor(() => groqChats() === 1, 5000, "the first attempt");
  await new Promise((r) => setTimeout(r, 50)); // now it's waiting before the retry
  mentor.stop();
  await waitFor(() => events.some((e) => e.type === "job-cancelled"), 2000, "cancelled");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(groqChats(), 1, "no retry after Stop");
  assert.equal(ollama.requests.filter((r) => r.path === "/api/chat").length, 0, "and no local answer either: Stop means stop");
});

test("core: Ollama wasn't running at start → a free health check notices when it starts, and code can be answered again", async (t) => {
  const { mentor, next, events } = await setup(t, { overrides: { ollamaUrl: "http://127.0.0.1:9" } });
  assert.equal(mentor.localAvailable, false);
  const check = next();
  assert.equal(check.ms, 60_000);
  await check.fn();
  assert.equal(mentor.localAvailable, false, "still down: checks continue");
  assert.equal(next().ms, 120_000, "backing off");
  mentor.config.ollamaUrl = ollama.url; // Ollama starts (the adapter reads the address on every call)
  await next().fn();
  assert.equal(mentor.localAvailable, true);
  assert.ok(events.some((e) => e.type === "info" && /Ollama is running now/.test(e.data.message)));
});

test("core (the learner's rule): the destination shown before sending is an upper limit", async (t) => {
  const { mentor, done, groqChats } = await setup(t);
  // The line showed 💻 (say Groq was paused then); Groq is fine by the time it's sent: it STILL stays local.
  await mentor.ask("what is a loop?", { general: true, allowCloud: false });
  assert.equal(done().at(-1).brain, "local");
  assert.equal(groqChats(), 0, "never less private than what was shown");
  assert.equal(mentor.chooseBrain("general", [{ role: "system", content: "x" }, { role: "user", content: "what is a loop?" }], { optIn: true, allowCloud: false }).reason, "kept-local-as-shown");
  // The line showed ☁, but Groq fails by the time it's sent: falling back to Ollama is allowed.
  groq.fail = { status: 500 };
  await mentor.ask("what is a loop?", { general: true, allowCloud: true });
  assert.equal(done().at(-1).brain, "local");
  assert.equal(groqChats(), 3);
});
