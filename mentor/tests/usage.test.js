// M1 Step 5: local usage tracking (providers/usage.js + core.js), per provider and day, in logs/provider-usage.json.
// Local only; numbers and fixed labels only; tokens the provider REPORTED are kept apart from ESTIMATES, and a count a
// provider didn't report is never stored as a number it gave. Fake-only (fake Groq, fake Ollama, the network guard).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig } from "../core.js";
import { emptyStore, recordUsage, sanitizeStore, pruneDays, providerDay, estimateTokens, KEEP_DAYS } from "../providers/usage.js";
import { startFakeOllama } from "./helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "./helpers/fake-groq.js";

const DAY = "2026-11-29";

// ---------------- Unit ----------------

test("reported and estimated tokens are kept apart, and a count that wasn't reported is never stored as reported", () => {
  const s = emptyStore();
  recordUsage(s, { day: DAY, provider: "ollama", tokens: { prompt: null, completion: 10 }, estimate: { prompt: 350, completion: 999 } });
  let t = providerDay(s, DAY, "ollama").tokens;
  assert.deepEqual([t.reportedPrompt, t.reportedCompletion, t.estimatedPrompt, t.estimatedCompletion], [0, 10, 350, 0], "the reported completion wins; only the missing prompt is estimated");
  assert.deepEqual([t.reportedRequests, t.estimatedRequests], [1, 1]);
  recordUsage(s, { day: DAY, provider: "ollama", tokens: { prompt: 0, completion: 0 }, estimate: { prompt: 50, completion: 50 } });
  t = providerDay(s, DAY, "ollama").tokens;
  assert.deepEqual([t.estimatedPrompt, t.reportedRequests], [350, 2], "a REPORTED 0 is a real number: no estimate is added");
  recordUsage(s, { day: DAY, provider: "groq", tokens: { prompt: null, completion: null }, estimate: { prompt: 20, completion: 30 } });
  const g = providerDay(s, DAY, "groq").tokens;
  assert.deepEqual([g.reportedPrompt + g.reportedCompletion, g.estimatedPrompt + g.estimatedCompletion, g.reportedRequests], [0, 50, 0], "nothing reported: all estimated, nothing invented");
  assert.equal(estimateTokens("x".repeat(35)), 10, "≈ characters ÷ 3.5");
});

test("counters per provider, and errors by fixed reason labels only (a message is never stored)", () => {
  const s = emptyStore();
  for (const event of [{ request: true }, { request: true }, { retry: true }, { fallback: true }, { notSent: true }, { healthCheck: true }, { error: "server" }, { error: `Invalid key ${FAKE_KEY}` }]) {
    recordUsage(s, { day: DAY, provider: "groq", ...event });
  }
  const g = providerDay(s, DAY, "groq");
  assert.deepEqual([g.requests, g.retries, g.fallbacks, g.notSent, g.healthChecks], [2, 1, 1, 1, 1]);
  assert.deepEqual(g.errors, { server: 1, other: 1 }, "an unknown reason (or a message) becomes 'other'");
  assert.ok(!JSON.stringify(s).includes(FAKE_KEY));
  assert.throws(() => recordUsage(s, { day: DAY, provider: "../../evil", request: true }), /Not a provider id/);
});

test("the store that's written keeps only numbers and fixed labels; anything else is dropped; 31 days are kept", () => {
  const dirty = { days: {
    [DAY]: { groq: { requests: 2, prompt: "MY SECRET QUESTION", tokens: { reportedPrompt: 5, answer: "full answer text" }, errors: { server: 1, "my password is Bear2027z": 3 }, model: "gpt-oss-120b \"; rm -rf" } },
    "not-a-day": { groq: { requests: 9 } },
  } };
  const clean = sanitizeStore(dirty);
  const text = JSON.stringify(clean);
  for (const bad of ["MY SECRET QUESTION", "full answer text", "Bear2027z", "rm -rf", "not-a-day"]) assert.ok(!text.includes(bad), bad);
  assert.equal(clean.days[DAY].groq.requests, 2);
  assert.equal(clean.days[DAY].groq.tokens.reportedPrompt, 5);
  assert.match(clean.days[DAY].groq.model, /^[\w.:/-]+$/, "only safe characters in a model name (no spaces, quotes or ;)");
  const many = emptyStore();
  for (let i = 1; i <= 40; i++) recordUsage(many, { day: `2026-10-${String(i).padStart(2, "0")}`, provider: "ollama", request: true });
  pruneDays(many);
  assert.equal(Object.keys(many.days).length, KEEP_DAYS);
});

// ---------------- core.js with the fakes ----------------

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

async function setup(t, { key = true, legacy = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-usage-"));
  fs.writeFileSync(path.join(root, "PROGRESS.md"), "**Current phase:** 1 (JavaScript basics)\n");
  fs.mkdirSync(path.join(root, "lessons", "01"), { recursive: true });
  const fakeKey = ["gsk", `${"U".repeat(4)}abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH`].join("_"); // built at runtime
  fs.writeFileSync(path.join(root, "lessons", "01", "app.js"), `const PRIVATE_CODE_MARKER = 1;\nconst k = "${fakeKey}";\n`);
  const envFile = path.join(root, ".env");
  fs.writeFileSync(envFile, key ? `GROQ_API_KEY=${FAKE_KEY}\n` : "");
  if (legacy) {
    fs.mkdirSync(path.join(root, "logs"), { recursive: true });
    fs.writeFileSync(path.join(root, "logs", "cloud-usage.json"), JSON.stringify(legacy));
  }
  groq.requests.length = 0;
  groq.fail = null;
  groq.usage = { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 };
  groq.limits = { requestsPerDay: 1000, requestsLeft: 999, tokensPerMinute: 8000, tokensLeft: 7000 };
  groq.respond = () => "GROQ_ANSWER_MARKER A loop repeats code.\nSAY: A loop repeats code.";
  ollama.respond = () => "GOOD: LOCAL_ANSWER_MARKER ok.\nFIX: Nothing.\nHINT: Keep going.\nTEST IT: Try it.\nSAY: Local answer.";
  const config = loadConfig({ ollamaUrl: ollama.url, watchFolders: ["lessons"], cloud: { url: groq.url } }, { file: null });
  const mentor = new Mentor({ config, root, logDir: path.join(root, "logs"), envFile, deps: { sleep: async () => {}, healthSchedule: () => () => {} } });
  const events = [];
  mentor.on("provider-usage", (u) => events.push(u));
  await mentor.start({ watch: false, warmUp: false });
  t.after(async () => {
    await mentor.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const file = path.join(root, "logs", "provider-usage.json");
  const today = () => Object.values(JSON.parse(fs.readFileSync(file, "utf8")).days).at(-1);
  return { mentor, events, file, today, root, fakeKey };
}

test("core: an Ollama answer → its REPORTED completion count is stored as reported; the prompt count it left out is estimated", async (t) => {
  const { mentor, today } = await setup(t, { key: false });
  await mentor.ask("what is a loop?");
  const o = today().ollama;
  assert.equal(o.requests, 1);
  assert.equal(o.tokens.reportedCompletion, 10, "the fake Ollama reports eval_count: 10");
  assert.equal(o.tokens.reportedPrompt, 0, "it doesn't report prompt_eval_count (like a cached prompt)...");
  assert.ok(o.tokens.estimatedPrompt > 0, "...so the prompt is ESTIMATED, not stored as a reported 0");
  assert.equal(o.tokens.estimatedCompletion, 0, "the completion was reported: no estimate");
  assert.equal(mentor.usageSummary().cloud, null, "no Groq key: no cloud line");
});

test("core: Groq's reported numbers are stored as reported; when Groq reports nothing, everything is an estimate", async (t) => {
  const { mentor, today, events } = await setup(t);
  await mentor.ask("what is a loop?", { general: true });
  let g = today().groq;
  assert.deepEqual([g.requests, g.tokens.reportedPrompt, g.tokens.reportedCompletion, g.tokens.estimatedPrompt + g.tokens.estimatedCompletion], [1, 120, 40, 0]);
  groq.usage = null; // Groq sends no usage numbers this time
  await mentor.ask("and an array?", { general: true });
  g = today().groq;
  assert.deepEqual([g.requests, g.tokens.reportedPrompt + g.tokens.reportedCompletion], [2, 160], "nothing invented for the second answer");
  assert.ok(g.tokens.estimatedPrompt > 0 && g.tokens.estimatedCompletion > 0, "it's estimated instead");
  assert.deepEqual([g.tokens.reportedRequests, g.tokens.estimatedRequests], [1, 1]);
  const summary = events.at(-1).cloud;
  assert.equal(summary.reportedTokens, 160);
  assert.ok(summary.estimatedTokens > 0);
  assert.equal(summary.requestsLeftToday, 999);
});

test("core: retries, errors, fallbacks, requests not sent, and health checks are counted per provider", async (t) => {
  const { mentor, today } = await setup(t);
  groq.fail = { status: 503 };
  await mentor.ask("q1", { general: true });
  let g = today().groq;
  assert.deepEqual([g.requests, g.retries, g.fallbacks, g.errors.server], [3, 2, 1, 1], "3 attempts (each a request), 2 retries, then the laptop answered");
  assert.equal(today().ollama.requests, 1);
  assert.ok(g.healthChecks >= 1, "the start-up model-list check is counted");

  mentor.cloudState.pausedUntil = 0;
  mentor.cloudState.openCount = 0;
  groq.fail = null;
  groq.limits = { requestsPerDay: 1000, requestsLeft: 0, tokensPerMinute: 8000, tokensLeft: 7000 };
  await mentor.ask("q2", { general: true }); // answered; Groq says 0 left
  await mentor.ask("q3", { general: true }); // not sent at all
  g = today().groq;
  assert.equal(g.requests, 4, "q3 never reached Groq");
  assert.equal(g.notSent, 1, "counted as 'not sent', not as a Groq error");
  assert.equal(g.errors["rate-limit"] ?? 0, 0);
  assert.equal(g.fallbacks, 2);
});

test("core: the usage file never contains a prompt, code, an answer, an error message or a secret", async (t) => {
  const { mentor, file, fakeKey } = await setup(t);
  await mentor.ask("UNIQUE_QUESTION_MARKER why is my code slow?"); // a normal question (attaches app.js: code + a key)
  await mentor.ask("UNIQUE_GENERAL_MARKER my password is Bear2027z, what is a loop?", { general: true });
  groq.fail = { status: 400, message: `ERROR_MESSAGE_MARKER near ${FAKE_KEY}` };
  await mentor.ask("what is an array?", { general: true });
  const raw = fs.readFileSync(file, "utf8");
  for (const bad of ["UNIQUE_QUESTION_MARKER", "UNIQUE_GENERAL_MARKER", "PRIVATE_CODE_MARKER", "GROQ_ANSWER_MARKER", "LOCAL_ANSWER_MARKER", "ERROR_MESSAGE_MARKER", "Bear2027z", fakeKey, FAKE_KEY, "loop"]) {
    assert.ok(!raw.includes(bad), `not in the usage file: ${bad.slice(0, 24)}`);
  }
  // Every key is from the fixed shape, every value a number, null, or a short model name.
  const allowed = new Set(["version", "days", "groq", "ollama", "requests", "retries", "fallbacks", "notSent", "healthChecks", "errors", "tokens", "limits", "model",
    "reportedPrompt", "reportedCompletion", "estimatedPrompt", "estimatedCompletion", "reportedRequests", "estimatedRequests",
    "requestsPerDay", "requestsLeftToday", "tokensPerMinute", "tokensLeftThisMinute", "auth", "payment-required", "rate-limit", "too-large", "bad-request", "server", "network", "timeout", "ollama-timeout", "other"]);
  const walk = (value, key = "") => {
    if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) {
        assert.ok(allowed.has(k) || /^\d{4}-\d{2}-\d{2}$/.test(k), `unexpected key: ${k}`);
        walk(v, k);
      }
    } else if (typeof value === "string") assert.equal(key, "model", `a string outside 'model': ${key}`);
    else assert.ok(value === null || Number.isFinite(value), `${key}: ${value}`);
  };
  walk(JSON.parse(raw));
});

test("core: upgrade day: today's numbers in the old cloud-usage.json are carried over once; the old file is never written again", async (t) => {
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const legacy = { day, requests: 5, promptTokens: 300, completionTokens: 100, fallbacks: 1, retries: 0, healthChecks: 2, limits: { requestsPerDay: 1000, requestsLeftToday: 995 } };
  const { mentor, root } = await setup(t, { legacy });
  const before = fs.readFileSync(path.join(root, "logs", "cloud-usage.json"), "utf8");
  assert.equal(mentor.usageSummary().cloud.requests, 5, "today's earlier Groq requests are still counted");
  assert.equal(mentor.usageSummary().cloud.reportedTokens, 400);
  await mentor.ask("what is a loop?", { general: true });
  assert.equal(mentor.usageSummary().cloud.requests, 6);
  assert.equal(fs.readFileSync(path.join(root, "logs", "cloud-usage.json"), "utf8"), before, "the old file is left as it was");
});

test("core: the Today summary says why Groq is off (402: it asked for payment)", async (t) => {
  const { mentor } = await setup(t);
  groq.fail = { status: 402 };
  await mentor.ask("what is a loop?", { general: true });
  const c = mentor.usageSummary().cloud;
  assert.equal(c.off, "payment");
  assert.equal(c.ready, false);
  assert.equal(c.errors["payment-required"], 1);
  assert.equal(mentor.usageSummary().local.requests, 1, "the laptop answered");
});
