// A tiny local proxy in front of the REAL Ollama, for the smoke suite (2026-11-29, bridge isolation). It forwards every
// request unchanged (answers stream straight back; a cancelled request is cancelled upstream too) and keeps the chat
// request bodies IN MEMORY, so the test can check what Kiritan sent (for example: no VS Code context) without logging
// any of it.

import http from "node:http";

export async function startRecordingProxy(targetUrl) {
  const target = new URL(targetUrl);
  const host = target.hostname === "localhost" ? "127.0.0.1" : target.hostname; // Ollama listens on IPv4 by default
  const bodies = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      if (/^\/api\/(chat|generate)\b/.test(req.url ?? "")) bodies.push(body.toString("utf8"));
      const upstream = http.request({ host, port: target.port || 80, path: req.url, method: req.method, headers: { ...req.headers, host: target.host } }, (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      });
      upstream.on("error", (err) => {
        if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain" });
        res.end(`proxy: ${err.message}`);
      });
      res.on("close", () => upstream.destroy()); // Stop in Kiritan closes the request: Ollama stops too
      upstream.end(body);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    bodies: () => bodies.slice(),
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}
