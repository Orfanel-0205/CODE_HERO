// A pretend Ollama server for tests. It answers like Ollama does, but instantly and without a GPU.
// You decide what it "says" by setting fake.respond, and how slowly with fake.chunkDelayMs.

import http from "node:http";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function startFakeOllama({ models = ["gemma3:4b"], capabilities = {} } = {}) {
  const fake = {
    url: "",
    requests: [],          // every request body the app sent, in order
    aborted: 0,            // how many AI answers were cut off because the app hung up
    chunkDelayMs: 0,       // delay between streamed pieces
    chunkSize: 16,
    respond: () => "GOOD: Looks fine.\nSAY: Looks fine.",
    models,
    close: null,
  };

  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const sendJson = (data) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };

    if (req.url === "/api/tags") return sendJson({ models: fake.models.map((name) => ({ name })) });
    if (req.url === "/api/ps") return sendJson({ models: [] });
    if (req.url === "/api/show") return sendJson({ capabilities: capabilities[body.model] ?? ["completion"] });
    if (req.url === "/api/generate") {
      fake.requests.push({ path: req.url, body });
      return sendJson({ done: true });
    }
    if (req.url === "/api/chat") {
      fake.requests.push({ path: req.url, body });
      const text = String(await fake.respond(body));
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      let hungUp = false;
      res.on("close", () => {
        if (!res.writableFinished) {
          hungUp = true;
          fake.aborted++;
        }
      });
      for (let i = 0; i < text.length && !hungUp; i += fake.chunkSize) {
        res.write(`${JSON.stringify({ message: { role: "assistant", content: text.slice(i, i + fake.chunkSize) }, done: false })}\n`);
        if (fake.chunkDelayMs) await sleep(fake.chunkDelayMs);
      }
      if (!hungUp) {
        res.end(`${JSON.stringify({ message: { role: "assistant", content: "" }, done: true, eval_count: 10, eval_duration: 1e9 })}\n`);
      }
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  fake.close = () => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  });
  return fake;
}

/** The last thing the "user" said in a chat request (handy for checking prompts). */
export function lastUserMessage(body) {
  return [...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? "";
}
