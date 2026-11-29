// M1 Step 1: the generic OpenAI-compatible adapter, and Groq as one preset of it.
// Part 1 pins down exactly what the Groq client did BEFORE the extraction (written and run against the old cloud.js
// first), so "no behavior change" is measured, not assumed. Everything talks to the fake server on 127.0.0.1:
// no real key, no real quota, no internet.

import test from "node:test";
import assert from "node:assert/strict";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as cloud from "../cloud.js";
import { createGroq, CloudError, describeCloudError } from "../cloud.js";
import { createOpenAICompatible, createThinkFilter, readKey } from "../providers/openai-compatible.js";
import { describeProviderError } from "../providers/errors.js";
import { startFakeGroq, FAKE_KEY } from "./helpers/fake-groq.js";
import { startFakeOpenAI } from "./helpers/fake-openai.js";

let groq;
let other; // a second, made-up provider on the generic fake (the usual /v1 path and "usage" field)
test.before(async () => {
  groq = await startFakeGroq();
  other = await startFakeOpenAI({ models: ["example/small", "example/large"] });
});
test.after(async () => {
  await groq.close();
  await other.close();
});
function reset() {
  groq.requests.length = 0;
  groq.fail = null;
  groq.reasoning = "";
  groq.firstTokenDelayMs = 0;
  groq.chunkDelayMs = 0;
  groq.chunkSize = 12;
  groq.respond = () => "GOOD: Looks fine.\nSAY: Looks fine.";
}
const client = () => createGroq({ apiKey: FAKE_KEY, url: groq.url });
const chats = () => groq.requests.filter((r) => r.path.endsWith("/chat/completions"));

// ---------------- Part 1: Groq, through the cloud.js compatibility layer ----------------

test("Groq: cloud.js still exports everything core.js, the benchmark and the tests use", () => {
  for (const name of ["DEFAULT_ENV_FILE", "GROQ_URL", "readApiKey", "CloudError", "describeCloudError", "parseDuration", "readRateLimits", "cloudMaxTokens", "fitMaxTokens", "reasoningFor", "createGroq"]) {
    assert.ok(name in cloud, `cloud.js exports ${name}`);
  }
  assert.equal(cloud.GROQ_URL, "https://api.groq.com/openai/v1");
  assert.throws(() => createGroq({}), /No Groq key/);
  assert.equal(client().provider, "groq");
});

test("Groq: streams the answer, sends the same request as before, reports usage and limits", async () => {
  reset();
  groq.respond = () => "GOOD: Streams in pieces.\nSAY: Done.";
  const pieces = [];
  let limitsSeen = null;
  const result = await client().chat({
    model: "openai/gpt-oss-120b", messages: [{ role: "user", content: "hi" }], maxTokens: 3000, reasoningEffort: "low",
    onToken: (p) => pieces.push(p), onLimits: (l) => { limitsSeen = l; },
  });
  assert.equal(result.text, "GOOD: Streams in pieces.\nSAY: Done.");
  assert.ok(pieces.length > 1, "it streamed in pieces");
  assert.equal(pieces.join(""), result.text);
  const [req] = chats();
  assert.equal(req.path, "/openai/v1/chat/completions");
  assert.equal(req.auth, `Bearer ${FAKE_KEY}`);
  assert.deepEqual(req.body, {
    model: "openai/gpt-oss-120b", messages: [{ role: "user", content: "hi" }], stream: true, temperature: 0.3,
    max_completion_tokens: 3000, reasoning_effort: "low",
  });
  assert.deepEqual(result.usage, { promptTokens: 120, completionTokens: 40 });
  assert.deepEqual(result.limits, {
    requestsPerDay: 1000, requestsLeftToday: 999, tokensPerMinute: 8000, tokensLeftThisMinute: 7000,
    requestsResetSeconds: 86.4, tokensResetSeconds: 7.66,
  });
  assert.deepEqual(limitsSeen, result.limits);
});

test("Groq: reasoning_effort only for gpt-oss models; an older model never gets it", async () => {
  reset();
  await client().chat({ model: "llama-3.1-8b-instant", messages: [], reasoningEffort: "high" });
  assert.equal("reasoning_effort" in chats()[0].body, false);
  assert.equal(chats()[0].body.max_completion_tokens, 2048, "the default answer room");
});

test("Groq: hidden thinking (reasoning deltas and <think> tags split across pieces) is never in the answer", async () => {
  reset();
  groq.reasoning = "SECRET_REASONING about the user";
  groq.respond = () => "<think>more SECRET_REASONING</think>GOOD: Visible.\nSAY: Visible.";
  groq.chunkSize = 3; // so "<think>" and "</think>" arrive cut into pieces
  let thinking = 0;
  const pieces = [];
  const result = await client().chat({ model: "openai/gpt-oss-120b", messages: [], onToken: (p) => pieces.push(p), onThinking: () => thinking++ });
  assert.equal(result.text, "GOOD: Visible.\nSAY: Visible.");
  assert.doesNotMatch(pieces.join(""), /SECRET|think>/);
  assert.ok(thinking > 0, "the window can show that it's thinking");
});

test("Groq: every HTTP failure becomes a CloudError with the same reason as before", async () => {
  const cases = [
    [{ status: 401 }, "auth"],
    [{ status: 403 }, "auth"],
    [{ status: 402 }, "payment-required"], // M1 Step 4: the cost guard (was "bad-request" before Step 4)
    [{ status: 413 }, "too-large"],
    [{ status: 400, message: "Request too large for model" }, "too-large"],
    [{ status: 400, message: "Please reduce your message size" }, "too-large"],
    [{ status: 400, message: "Unknown parameter" }, "bad-request"],
    [{ status: 429, retryAfter: "30", message: "Rate limit reached" }, "rate-limit"],
    [{ status: 500 }, "server"],
    [{ status: 503 }, "server"],
  ];
  for (const [fail, reason] of cases) {
    reset();
    groq.fail = fail;
    let limitsSeen = null;
    await assert.rejects(client().chat({ model: "llama-3.1-8b-instant", messages: [], onLimits: (l) => { limitsSeen = l; } }), (err) => {
      assert.ok(err instanceof CloudError, `${fail.status}: a CloudError`);
      assert.equal(err.reason, reason, `${fail.status} ${fail.message ?? ""} → ${reason}`);
      assert.equal(err.status, fail.status);
      if (reason === "rate-limit") assert.equal(err.retryAfterSeconds, 30);
      return true;
    });
    assert.equal(limitsSeen?.requestsPerDay, 1000, `${fail.status}: the limits are read even from a failed answer`);
  }
});

test("Groq: a 400 with reasoning_effort is retried once without it", async () => {
  reset();
  groq.fail = (body) => (body.reasoning_effort ? { status: 400, message: "reasoning_effort is not supported" } : null);
  const result = await client().chat({ model: "openai/gpt-oss-20b", messages: [], reasoningEffort: "low" });
  assert.match(result.text, /Looks fine/);
  assert.equal(chats().length, 2);
  assert.equal(chats()[0].body.reasoning_effort, "low");
  assert.equal("reasoning_effort" in chats()[1].body, false);

  reset();
  groq.fail = { status: 400, message: "bad" };
  await assert.rejects(client().chat({ model: "llama-3.1-8b-instant", messages: [] }), /bad/);
  assert.equal(chats().length, 1, "no retry when reasoning_effort wasn't sent");
});

test("Groq: no connection → network; too slow → timeout; Stop → AbortError, never a fallback error", async () => {
  await assert.rejects(createGroq({ apiKey: FAKE_KEY, url: "http://127.0.0.1:9/openai/v1" }).chat({ model: "m", messages: [] }),
    (err) => err instanceof CloudError && err.reason === "network");

  reset();
  groq.fail = { hang: true };
  const started = Date.now();
  await assert.rejects(client().chat({ model: "m", messages: [], timeoutMs: 300 }), (err) => err instanceof CloudError && err.reason === "timeout");
  assert.ok(Date.now() - started < 2000);

  reset();
  groq.respond = () => "GOOD: ".padEnd(3000, "long answer ");
  groq.chunkDelayMs = 20;
  const stop = new AbortController();
  const abortedBefore = groq.aborted;
  const pending = client().chat({ model: "m", messages: [], signal: stop.signal, onToken: () => stop.abort() });
  await assert.rejects(pending, (err) => !(err instanceof CloudError) && err.name === "AbortError");
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(groq.aborted > abortedBefore, "the request was really closed");
});

test("Groq: a stream that breaks halfway → network; an error event inside the stream → server", async () => {
  reset();
  groq.respond = () => "GOOD: This answer is cut off in the middle...";
  groq.chunkDelayMs = 5;
  groq.fail = { midStream: true };
  await assert.rejects(client().chat({ model: "m", messages: [] }), (err) => err instanceof CloudError && err.reason === "network");

  reset();
  groq.fail = { streamError: `overloaded, key ${FAKE_KEY}` };
  await assert.rejects(client().chat({ model: "m", messages: [] }),
    (err) => err instanceof CloudError && err.reason === "server" && err.message.includes("[key hidden]") && !err.message.includes(FAKE_KEY));
});

test("Groq: the key never appears in an error, even when the provider echoes it", async () => {
  reset();
  groq.fail = { status: 400, message: `bad request from ${FAKE_KEY}` };
  await assert.rejects(client().chat({ model: "m", messages: [] }), (err) => err.message.includes("[key hidden]") && !err.message.includes(FAKE_KEY));
  reset();
});

test("Groq: listModels returns the model names; a wrong key is an auth error", async () => {
  reset();
  assert.deepEqual(await client().listModels(), ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
  const wrongKey = ["gsk", "wrong", "key", "000"].join("_"); // built at runtime, so the secret scanner never sees a key-like literal (M0 rule)
  await assert.rejects(createGroq({ apiKey: wrongKey, url: groq.url }).listModels(), (err) => err instanceof CloudError && err.reason === "auth");
});

test("Groq: the window's short explanations are word-for-word the same", () => {
  const say = (reason, extra = {}) => describeCloudError(new CloudError("m", { reason, ...extra }));
  assert.equal(say("auth"), "the Groq key in mentor/.env isn't valid");
  assert.equal(say("rate-limit"), "Groq's free limit is reached");
  assert.equal(say("rate-limit", { retryAfterSeconds: 30 }), "Groq's free limit is reached (back in about 30 s)");
  assert.equal(say("rate-limit", { retryAfterSeconds: 600 }), "Groq's free limit is reached (back in about 10 min)");
  assert.equal(say("rate-limit", { retryAfterSeconds: 7200 }), "Groq's free limit is reached (back in about 2 h)");
  assert.equal(say("too-large"), "the request was too big for Groq's free plan");
  assert.equal(say("network"), "Groq can't be reached (no internet?)");
  assert.equal(say("timeout"), "Groq took too long to answer");
  assert.equal(say("server"), "Groq had a problem on its side");
  assert.equal(say("bad-request"), "Groq refused the request (m)");
  assert.equal(say("payment-required"), "Groq asked for payment (HTTP 402) and Kiritan never pays: Groq is switched off", "M1 Step 4");
});

// ---------------- Part 2: the generic adapter (any OpenAI-compatible provider) ----------------

// A made-up provider, defined ONLY by settings: no code of its own. This is how a new free provider gets added.
const EXAMPLE = { id: "example", label: "Example" };
const exampleClient = (extra = {}) => createOpenAICompatible({ ...EXAMPLE, baseUrl: other.url, apiKey: FAKE_KEY, ...extra });
function resetOther() {
  other.requests.length = 0;
  other.fail = null;
  other.reasoning = "";
  other.firstTokenDelayMs = 0;
  other.chunkDelayMs = 0;
  other.chunkSize = 12;
  other.respond = () => "GOOD: From the other provider.\nSAY: Hi.";
}

test("generic: a second provider needs only settings; it gets the standard request, not Groq's", async () => {
  resetOther();
  const c = exampleClient();
  assert.equal(c.provider, "example");
  assert.equal(c.label, "Example");
  assert.deepEqual(await c.listModels(), ["example/small", "example/large"]);
  const result = await c.chat({ model: "example/small", messages: [{ role: "user", content: "hi" }], maxTokens: 500, reasoningEffort: "high" });
  assert.equal(result.text, "GOOD: From the other provider.\nSAY: Hi.");
  const req = other.requests.find((r) => r.path === "/v1/chat/completions");
  assert.deepEqual(req.body, { model: "example/small", messages: [{ role: "user", content: "hi" }], stream: true, temperature: 0.3, max_tokens: 500 },
    "max_tokens (the common field), and no reasoning_effort unless the preset says the model accepts it");
  assert.deepEqual(result.usage, { promptTokens: 120, completionTokens: 40 }, "usage read from the standard 'usage' field");
  assert.equal(result.limits.requestsPerDay, 1000);
});

test("generic: the key goes only in the Authorization header, never in the address or the body", async () => {
  resetOther();
  await exampleClient().chat({ model: "example/small", messages: [{ role: "user", content: "question" }] });
  for (const r of other.requests) {
    assert.equal(r.auth, `Bearer ${FAKE_KEY}`);
    assert.ok(!r.path.includes(FAKE_KEY) && !JSON.stringify(r.body).includes(FAKE_KEY));
  }
});

test("generic: failures carry the provider's id and use its own name in the window's words", async () => {
  for (const [fail, reason] of [[{ status: 401 }, "auth"], [{ status: 402 }, "payment-required"], [{ status: 429, retryAfter: "12" }, "rate-limit"], [{ status: 502 }, "server"]]) {
    resetOther();
    other.fail = fail;
    await assert.rejects(exampleClient().chat({ model: "m", messages: [] }), (err) => {
      assert.ok(err instanceof CloudError);
      assert.equal(err.reason, reason);
      assert.equal(err.provider, "example", "the router will know which provider to pause");
      return true;
    });
  }
  assert.equal(describeProviderError(new CloudError("m", { reason: "network" }), "Example"), "Example can't be reached (no internet?)");
  assert.equal(describeProviderError(new CloudError("m", { reason: "auth" }), "Example"), "the Example key in mentor/.env isn't valid");
  assert.throws(() => createOpenAICompatible({ ...EXAMPLE, baseUrl: other.url }), /No Example key/);
  assert.throws(() => createOpenAICompatible({ id: "x", apiKey: FAKE_KEY }), /needs an id and a baseUrl/);
});

test("generic: a slow first word is fine within the time limit", async () => {
  resetOther();
  other.firstTokenDelayMs = 300;
  const result = await exampleClient().chat({ model: "m", messages: [], timeoutMs: 3000 });
  assert.match(result.text, /other provider/);
});

test("generic: reasoning_effort and the usage field are per-provider settings", async () => {
  resetOther();
  const c = exampleClient({ answerLengthParam: "max_completion_tokens", reasoningEffort: (model, e) => (model.startsWith("example/") ? e : undefined) });
  await c.chat({ model: "example/large", messages: [], reasoningEffort: "medium", maxTokens: 900 });
  const body = other.requests.at(-1).body;
  assert.equal(body.reasoning_effort, "medium");
  assert.equal(body.max_completion_tokens, 900);
  assert.equal("max_tokens" in body, false);
});

test("think filter: <think> tags are hidden however the answer is cut into pieces, and normal '<' stays", () => {
  const run = (text, size) => {
    let visible = "";
    let thinking = 0;
    const f = createThinkFilter({ onVisible: (v) => { visible += v; }, onThinking: () => thinking++ });
    for (let i = 0; i < text.length; i += size) f.push(text.slice(i, i + size));
    f.end();
    return { visible, thinking };
  };
  for (let size = 1; size <= 12; size++) {
    assert.equal(run("<think>secret plan</think>GOOD: ok", size).visible, "GOOD: ok", `pieces of ${size}`);
    assert.equal(run("A<think>x</think>B<think>y</think>C", size).visible, "ABC", `two thinking parts, pieces of ${size}`);
    assert.equal(run("if (a < b && c <= d) { x = \"<thin\"; }", size).visible, "if (a < b && c <= d) { x = \"<thin\"; }", `code with '<' is untouched, pieces of ${size}`);
    assert.equal(run("ends with <thi", size).visible, "ends with <thi", `a half tag at the very end is just text, pieces of ${size}`);
    assert.equal(run("before<think>never closed", size).visible, "before", `an unclosed <think> hides the rest, pieces of ${size}`);
  }
  assert.ok(run("<think>long thinking</think>ok", 2).thinking > 0, "the window can show that it's thinking");
});

test("readKey: reads one named key from .env; other names and the example placeholder don't count", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-readkey-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, `GROQ_API_KEY=${FAKE_KEY}\nEXAMPLE_API_KEY=your-key-here\n`);
  assert.equal(readKey(file, "GROQ_API_KEY"), FAKE_KEY);
  assert.equal(readKey(file, "EXAMPLE_API_KEY"), null, "the example placeholder is not a key");
  assert.equal(readKey(file, "MISSING_API_KEY"), null);
  assert.equal(readKey(null, "GROQ_API_KEY"), null);
  assert.equal(readKey(path.join(dir, "nope.env"), "GROQ_API_KEY"), null);
});
