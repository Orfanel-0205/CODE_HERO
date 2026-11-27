// A pretend Groq server for tests: it answers like Groq's OpenAI-style API (server-sent events),
// instantly and offline. Set fake.respond for the answer, fake.fail to simulate problems
// ({ status: 429, retryAfter: "30" }, { status: 401 }, { status: 500 }, { hang: true }).

import http from "node:http";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const FAKE_KEY = "gsk_test_FAKE_KEY_1234567890";

export async function startFakeGroq({ models = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"] } = {}) {
  const fake = {
    url: "",
    requests: [],        // { path, body, auth } for every request
    aborted: 0,
    respond: () => "GOOD: Looks fine.\nSAY: Looks fine.",
    reasoning: "",       // sent as reasoning deltas first (never shown to you)
    chunkDelayMs: 0,
    chunkSize: 12,
    fail: null,
    limits: { requestsPerDay: 1000, requestsLeft: 999, tokensPerMinute: 8000, tokensLeft: 7000 },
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
    if (req.headers.authorization !== `Bearer ${FAKE_KEY}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "Invalid API Key", type: "invalid_request_error" } }));
    }
    if (req.url === "/openai/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
    }
    if (req.url !== "/openai/v1/chat/completions") {
      res.writeHead(404);
      return res.end();
    }
    const fail = typeof fake.fail === "function" ? fake.fail(body) : fake.fail;
    if (fail?.hang) return; // never answers (timeout test)
    if (fail?.status) {
      res.writeHead(fail.status, { "Content-Type": "application/json", ...limitHeaders, ...(fail.retryAfter ? { "retry-after": fail.retryAfter } : {}) });
      return res.end(JSON.stringify({ error: { message: fail.message ?? `Fake error ${fail.status}` } }));
    }

    res.writeHead(200, { "Content-Type": "text/event-stream", ...limitHeaders });
    let hungUp = false;
    res.on("close", () => { if (!res.writableFinished) { hungUp = true; fake.aborted++; } });
    const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
    const chunk = (delta, extra = {}) => ({ id: "fake", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta, finish_reason: null }], ...extra });
    send(chunk({ role: "assistant", content: "" }));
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
    if (fail?.midStream) {
      await sleep(50); // let the pieces already written reach the app
      res.destroy();   // then the connection breaks before the answer is finished
      return;
    }
    send({ id: "fake", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], x_groq: { usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 } } });
    res.end("data: [DONE]\n\n");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${server.address().port}/openai/v1`;
  fake.close = () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); });
  return fake;
}
