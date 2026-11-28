// A pretend OpenAI-compatible server for tests (M1 Step 1). It answers like the OpenAI chat API that Groq and most
// other providers copy (server-sent events), instantly and offline, on 127.0.0.1 only. It never touches the
// internet and never uses a real key or quota.
//
//   fake.respond(body)   → the answer text (it may contain <think>…</think>, which the adapter must hide)
//   fake.reasoning       → sent first as reasoning deltas (never shown to the user)
//   fake.fail            → a problem to simulate on chat requests, or a function (body) => problem | null:
//                            { status: 401 | 402 | 413 | 429 | 500 …, message?, retryAfter?, headers? }  an HTTP error
//                            { hang: true }             never answers (timeout tests)
//                            { midStream: true }        the connection breaks after part of the answer
//                            { streamError: "text" }    an error event arrives inside the stream
//   fake.firstTokenDelayMs, fake.chunkDelayMs, fake.chunkSize  → timing of the stream
//   fake.limits          → the x-ratelimit-* headers sent with every chat answer
//   fake.usage           → the token counts reported at the end of a stream
//   fake.requests        → { path, body, auth } for every request;  fake.aborted counts hung-up streams
//
// Options: basePath ("/v1"; Groq uses "/openai/v1"), key (the only key it accepts), models (for GET /models),
// usageField ("usage", or "x_groq" like Groq: { x_groq: { usage } }).

import http from "node:http";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Shaped like a Groq key on purpose, so the "never show the key" tests also cover provider-shaped keys.
export const FAKE_KEY = "gsk_test_FAKE_KEY_1234567890";

export async function startFakeOpenAI({ basePath = "/v1", key = FAKE_KEY, models = ["fake/model-a", "fake/model-b"], usageField = "usage" } = {}) {
  const fake = {
    url: "",
    requests: [],
    aborted: 0,
    respond: () => "GOOD: Looks fine.\nSAY: Looks fine.",
    reasoning: "",
    firstTokenDelayMs: 0,
    chunkDelayMs: 0,
    chunkSize: 12,
    fail: null,
    limits: { requestsPerDay: 1000, requestsLeft: 999, tokensPerMinute: 8000, tokensLeft: 7000 },
    usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
    close: null,
  };

  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    fake.requests.push({ path: req.url, body, auth: req.headers.authorization ?? null });
    const limitHeaders = {
      "x-ratelimit-limit-requests": String(fake.limits.requestsPerDay),
      "x-ratelimit-remaining-requests": String(fake.limits.requestsLeft),
      "x-ratelimit-limit-tokens": String(fake.limits.tokensPerMinute),
      "x-ratelimit-remaining-tokens": String(fake.limits.tokensLeft),
      "x-ratelimit-reset-requests": "1m26.4s",
      "x-ratelimit-reset-tokens": "7.66s",
    };
    if (req.headers.authorization !== `Bearer ${key}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "Invalid API Key", type: "invalid_request_error" } }));
    }
    if (req.url === `${basePath}/models`) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
    }
    if (req.url !== `${basePath}/chat/completions`) {
      res.writeHead(404);
      return res.end();
    }
    const fail = typeof fake.fail === "function" ? fake.fail(body) : fake.fail;
    if (fail?.hang) return; // never answers (timeout test)
    if (fail?.status) {
      res.writeHead(fail.status, { "Content-Type": "application/json", ...limitHeaders, ...(fail.retryAfter ? { "retry-after": fail.retryAfter } : {}), ...(fail.headers ?? {}) });
      return res.end(JSON.stringify({ error: { message: fail.message ?? `Fake error ${fail.status}` } }));
    }

    res.writeHead(200, { "Content-Type": "text/event-stream", ...limitHeaders });
    let hungUp = false;
    res.on("close", () => { if (!res.writableFinished) { hungUp = true; fake.aborted++; } });
    const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
    const chunk = (delta, extra = {}) => ({ id: "fake", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta, finish_reason: null }], ...extra });
    send(chunk({ role: "assistant", content: "" }));
    if (fake.firstTokenDelayMs) await sleep(fake.firstTokenDelayMs);
    for (let i = 0; i < fake.reasoning.length && !hungUp; i += fake.chunkSize) {
      send(chunk({ reasoning: fake.reasoning.slice(i, i + fake.chunkSize) }));
      if (fake.chunkDelayMs) await sleep(fake.chunkDelayMs);
    }
    const text = String(await fake.respond(body));
    for (let i = 0; i < text.length && !hungUp; i += fake.chunkSize) {
      send(chunk({ content: text.slice(i, i + fake.chunkSize) }));
      if (fake.chunkDelayMs) await sleep(fake.chunkDelayMs);
    }
    if (hungUp) return;
    if (fail?.streamError) {
      send({ error: { message: fail.streamError } });
      return res.end();
    }
    if (fail?.midStream) {
      await sleep(50); // let the pieces already written reach the app
      res.destroy();   // then the connection breaks before the answer is finished
      return;
    }
    const usage = { ...fake.usage };
    send({ id: "fake", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], ...(usageField === "x_groq" ? { x_groq: { usage } } : { usage }) });
    res.end("data: [DONE]\n\n");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${server.address().port}${basePath}`;
  fake.close = () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); });
  return fake;
}
