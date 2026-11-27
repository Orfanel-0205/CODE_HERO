// The bridge: a tiny local web server, so the VS Code extension can tell Kiritan what you're working on.
//
// Safety rules (each one is tested in tests/bridge.test.js):
//   - It only listens on 127.0.0.1, so other computers can't reach it.
//   - Every request needs a secret token. The token is saved in your user folder
//     (~/.code-hero/bridge.json), which only programs running as YOU can read.
//   - Requests from web browsers are refused (they always send an "Origin" header),
//     and so are requests with an unexpected Host, so a website can't talk to Kiritan.
//   - Requests are size-limited. The bridge itself can't read your files, run commands, or change anything.
//   - Phase 4.5 (Code with me): the extension can PICK UP Kiritan's proposed code changes (GET /events)
//     and report what you decided (POST /proposal). Only the extension edits files, and only after
//     you press Accept (in VS Code or in Kiritan's window). Every edit can be undone with Ctrl+Z.

import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const BRIDGE_FILE = path.join(os.homedir(), ".code-hero", "bridge.json");
const MAX_BODY_BYTES = 512 * 1024;
const VERSION = 1;

/**
 * Starts the bridge for a Mentor. Returns { port, file, close() }.
 * file: where the extension finds the port and token (tests use a temporary one).
 */
export async function startBridge(mentor, { file = BRIDGE_FILE, port = 0 } = {}) {
  const token = crypto.randomBytes(32).toString("hex");
  const expectedAuth = Buffer.from(`Bearer ${token}`);
  let actualPort = 0;

  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.headers.origin) return reply(403, { error: "Requests from web pages are not allowed." });
      const host = req.headers.host ?? "";
      if (host !== `127.0.0.1:${actualPort}` && host !== `localhost:${actualPort}`) {
        return reply(403, { error: "Unexpected host." });
      }
      const auth = Buffer.from(req.headers.authorization ?? "");
      if (auth.length !== expectedAuth.length || !crypto.timingSafeEqual(auth, expectedAuth)) {
        return reply(401, { error: "Missing or wrong token." });
      }

      mentor.noteEditorSeen(String(req.headers["user-agent"] ?? "editor"));
      if (req.method === "GET" && req.url === "/health") {
        return reply(200, { ok: true, app: "kiritan", version: VERSION, characterName: mentor.config.characterName });
      }
      if (req.method === "GET" && req.url.startsWith("/events")) {
        // A long request: it waits up to 25 s for something new for the editor (like a proposal).
        const after = Number(new URL(req.url, "http://127.0.0.1").searchParams.get("after"));
        const result = await mentor.waitForEditorEvents(Number.isFinite(after) ? after : -1, 25000);
        if (res.destroyed) return undefined;
        return reply(200, result);
      }
      if (req.method !== "POST") return reply(405, { error: "Use POST." });
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
        return reply(415, { error: "Send JSON." });
      }
      const body = await readJson(req);

      if (req.url === "/context") {
        mentor.setEditorContext(body);
        return reply(200, { ok: true });
      }
      if (req.url === "/terminal") {
        mentor.handleTerminalRun(body);
        return reply(200, { ok: true });
      }
      if (req.url === "/command") {
        const result = mentor.handleEditorCommand(body);
        return reply(result.ok ? 200 : 400, result);
      }
      if (req.url === "/proposal") {
        if (!mentor.coworker) return reply(404, { error: "Code with me isn't available." });
        const result = mentor.coworker.resolveFromEditor(body);
        return reply(result.ok ? 200 : 400, result);
      }
      return reply(404, { error: "Unknown endpoint." });
    } catch (err) {
      return reply(err.status ?? 400, { error: err.message });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  actualPort = server.address().port;

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ app: "kiritan", version: VERSION, port: actualPort, token, pid: process.pid, startedAt: new Date().toISOString() }), { mode: 0o600 });

  return {
    port: actualPort,
    file,
    token, // for tests only; the extension reads it from the file
    close: () => new Promise((resolve) => {
      // Only remove the file if it's still ours (another Kiritan may have started since).
      try {
        const saved = JSON.parse(fs.readFileSync(file, "utf8"));
        if (saved.pid === process.pid && saved.port === actualPort) fs.rmSync(file, { force: true });
      } catch { /* already gone */ }
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES * 4) {
        req.destroy(); // something is very wrong: stop reading
        return;
      }
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on("close", () => {
      if (!req.complete) reject(new Error("The request was cut off."));
    });
    req.on("end", () => {
      if (size > MAX_BODY_BYTES) {
        const err = new Error("Request too large.");
        err.status = 413;
        reject(err);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(new Error("That isn't valid JSON."));
      }
    });
    req.on("error", reject);
  });
}
