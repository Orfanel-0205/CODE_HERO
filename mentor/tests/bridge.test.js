// The bridge between VS Code and Kiritan: security first, then the whole flow with a fake AI.
// These tests send exactly the requests the VS Code extension sends.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { startBridge } from "../bridge.js";
import { startFakeOllama, lastUserMessage } from "./helpers/fake-ollama.js";
import { makeMentor, waitFor, sleep } from "./helpers/mentor-setup.js";
import { HELLO_WITH_PRINT } from "./helpers/incident.js";
import { networkGuard } from "./helpers/network-guard.mjs";

let fake;
test.before(async () => { fake = await startFakeOllama(); });
test.after(async () => { await fake.close(); });

function call(bridge, { method = "POST", route, body, token = bridge.token, headers = {} }) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const req = http.request({
      host: "127.0.0.1",
      port: bridge.port,
      path: route,
      method,
      headers: {
        ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    }, (res) => {
      let text = "";
      res.on("data", (c) => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

async function setup(t, overrides = {}) {
  const ctx = await makeMentor(t, fake, overrides);
  const bridgeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-bridge-")), "bridge.json");
  const bridge = await startBridge(ctx.mentor, { file: bridgeFile });
  t.after(() => bridge.close());
  const chatPrompts = () => fake.requests.filter((r) => r.path === "/api/chat").map((r) => lastUserMessage(r.body));
  return { ...ctx, bridge, bridgeFile, chatPrompts };
}

// ---------- Security ----------

test("bridge.json tells the extension the port and token, and is removed on close", async (t) => {
  const { bridge, bridgeFile } = await setup(t);
  const info = JSON.parse(fs.readFileSync(bridgeFile, "utf8"));
  assert.equal(info.port, bridge.port);
  assert.equal(info.token.length, 64);
  assert.equal(info.pid, process.pid);
  await bridge.close();
  assert.equal(fs.existsSync(bridgeFile), false);
});

test("security: no token, a wrong token, browsers, a wrong host and huge requests are all refused", async (t) => {
  const { bridge } = await setup(t);
  assert.equal((await call(bridge, { route: "/context", body: {}, token: null })).status, 401);
  assert.equal((await call(bridge, { route: "/context", body: {}, token: "f".repeat(64) })).status, 401);
  assert.equal((await call(bridge, { route: "/context", body: {}, headers: { Origin: "https://evil.example" } })).status, 403);
  assert.equal((await call(bridge, { route: "/context", body: {}, headers: { Host: "evil.example" } })).status, 403);
  assert.equal((await call(bridge, { route: "/context", body: "x".repeat(600 * 1024) })).status, 413);
  assert.equal((await call(bridge, { route: "/context", body: "{not json" })).status, 400);
  assert.equal((await call(bridge, { route: "/context", body: {}, headers: { "Content-Type": "text/plain" } })).status, 415);
  assert.equal((await call(bridge, { method: "GET", route: "/context" })).status, 405);
  assert.equal((await call(bridge, { route: "/nope", body: {} })).status, 404);
  const health = await call(bridge, { method: "GET", route: "/health" });
  assert.equal(health.status, 200);
  assert.equal(health.body.app, "kiritan");
});

test("bridge isolation: every request is counted at the bridge's first line, rejected ones too; /stats exists only for a test profile, needs the token, and holds no file contents", async (t) => {
  const ctx = await makeMentor(t, fake);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-bridge-stats-"));
  const bridge = await startBridge(ctx.mentor, { file: path.join(dir, "bridge.json"), statsEndpoint: true });
  const plain = await startBridge(ctx.mentor, { file: path.join(dir, "plain.json") }); // like the learner's real Kiritan
  t.after(async () => {
    await bridge.close();
    await plain.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const marker = `CONTENT_MARKER_${Date.now()}`;
  assert.equal((await call(bridge, { route: "/context", body: {}, token: null })).status, 401);
  assert.equal((await call(bridge, { route: "/context", body: {}, headers: { Origin: "https://evil.example" } })).status, 403);
  assert.equal((await call(bridge, { route: "/context", body: {}, headers: { Host: "evil.example" } })).status, 403);
  assert.equal((await call(bridge, { route: "/context", body: { content: "no file" } })).status, 400);
  const file = ctx.write("projects/x/app.js", "1;\n");
  const content = `// ${marker}\n`;
  assert.equal((await call(bridge, { route: "/context", body: { file, content, workspaceFolders: [path.dirname(file)] } })).status, 200);

  assert.equal((await call(bridge, { method: "GET", route: "/stats", token: null })).status, 401, "/stats needs the token");
  const res = await call(bridge, { method: "GET", route: "/stats" });
  assert.equal(res.status, 200);
  assert.equal(res.body.received, 5, "all 5 /context requests were counted, 4 of them rejected (asking for /stats isn't counted)");
  assert.deepEqual(res.body.byRoute, { "/context": 5 });
  assert.deepEqual(res.body.byStatus, { 200: 1, 400: 1, 401: 1, 403: 2 });
  // M2 Step 2: each entry also says which protocol and state it used (still metadata only).
  assert.deepEqual(res.body.contexts, [{ protocol: "legacy", state: "live", file, workspaceFolders: [path.dirname(file)], bytes: content.length }], "only the accepted one, as metadata");
  assert.ok(!JSON.stringify(res.body).includes(marker), "no file contents in the stats");
  assert.notEqual((await call(plain, { method: "GET", route: "/stats" })).status, 200, "without the test option there is no /stats");
});

// One HTTP request: did it reach a server, and if not, exactly how did it fail?
function probe(host, port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const req = http.request({ host, port, path: "/health", timeout: timeoutMs }, (res) => { res.resume(); resolve({ reached: true }); });
    req.on("error", (err) => resolve({ reached: false, code: err.code }));
    req.on("timeout", () => { req.destroy(); resolve({ reached: false, code: "TIMEOUT" }); });
    req.end();
  });
}

// What Windows itself says is LISTENING on a port (local addresses), from netstat.
function listeningAddresses(port) {
  const lines = ["TCP", "TCPv6"].flatMap((proto) => execFileSync("C:\\Windows\\System32\\NETSTAT.EXE", ["-ano", "-p", proto], { encoding: "utf8" }).split(/\r?\n/));
  return lines.map((l) => l.trim().split(/\s+/)).filter((cols) => cols.length >= 5 && cols[3] === "LISTENING" && cols[1].endsWith(`:${port}`)).map((cols) => cols[1]);
}

// M1 Step 2 review (the learner): a refused connection alone could be a false positive: the network guard, a
// firewall, or the old 1 s timeout (Windows takes about 2 s to report a refusal; the old test always "passed" on its
// timeout). So this checks the bridge's real listening address, and that the probe CAN see a server that listens.
test("the bridge only listens on 127.0.0.1 (checked with Windows' own view, a positive control, and a real refusal)", async (t) => {
  const { bridge } = await setup(t);
  const blockedBefore = networkGuard.blocked.length;

  // 1. Windows' own view: the bridge's port is listening on 127.0.0.1, and on no other address (not 0.0.0.0 or [::]).
  if (process.platform === "win32") {
    assert.deepEqual(listeningAddresses(bridge.port), [`127.0.0.1:${bridge.port}`], "netstat shows the bridge on 127.0.0.1 only");
  }
  assert.deepEqual(await probe("127.0.0.1", bridge.port), { reached: true }, "the bridge really is running on that port");

  const addresses = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal).map((a) => a.address);
  if (!addresses.length) return t.skip("no network address right now: only the netstat check ran");
  // 2. Positive control: a server that DOES listen on every address is reachable through this laptop's own address,
  //    so nothing (firewall, guard) would hide a bridge that listened there by mistake.
  const control = http.createServer((req, res) => res.end("control"));
  await new Promise((resolve) => control.listen(0, "0.0.0.0", resolve));
  t.after(() => new Promise((resolve) => control.close(resolve)));
  for (const address of addresses.slice(0, 2)) {
    assert.deepEqual(await probe(address, control.address().port), { reached: true }, `the probe can reach a listening server on ${address}`);
    // 3. The bridge on that address: Windows REFUSES the connection (nothing listens there), not a timeout.
    assert.deepEqual(await probe(address, bridge.port), { reached: false, code: "ECONNREFUSED" }, `the bridge isn't listening on ${address}`);
  }
  // 4. The network guard didn't step in (these are this machine's own addresses).
  assert.equal(networkGuard.blocked.length, blockedBefore, "the network guard didn't block anything here");
});

// ---------- Editor awareness ----------

test("regression (first session): questions use the file OPEN in VS Code, with unsaved changes, selection and problems", async (t) => {
  const { bridge, write, root, chatPrompts, done } = await setup(t);
  const hello = write("lessons/01-hello/hello.js", 'console.log("old saved version");\n');
  await sleep(20);
  write("lessons/02/newer.js", "const newestOnDisk = true;\n"); // the most recently changed file, NOT the open one

  const context = await call(bridge, {
    route: "/context",
    body: {
      file: hello,
      language: "javascript",
      dirty: true,
      content: HELLO_WITH_PRINT,
      cursor: { line: 6, character: 1 },
      selection: { startLine: 5, endLine: 6, text: 'const a = "Hello, CODE_HERO!";\nprint(a);' },
      diagnostics: [{ line: 6, severity: "error", message: "Cannot find name 'print'.", source: "ts", code: 2304 }],
      editor: "Visual Studio Code",
    },
  });
  assert.equal(context.status, 200);

  const ask = await call(bridge, { route: "/command", body: { command: "ask", question: "Why doesn't this work?" } });
  assert.equal(ask.status, 200);
  await waitFor(() => done().length === 1, 5000, "the answer");

  const prompt = chatPrompts().at(-1);
  assert.match(prompt, /the file I have open in VS Code \(lessons\/01-hello\/hello\.js\)/);
  assert.match(prompt, /print\(a\);/, "unsaved content was used");
  assert.match(prompt, /Line 6 \(error\): Cannot find name 'print'/, "VS Code's real problem was included");
  assert.match(prompt, /I selected lines 5–6/, "the selection was included");
  assert.match(prompt, /ReferenceError: print is not defined/, "the unsaved code was really run in a temp copy");
  assert.doesNotMatch(prompt, /newestOnDisk/, "not the most recently changed file");
  assert.equal(fs.readFileSync(hello, "utf8"), 'console.log("old saved version");\n', "the saved file was not touched");
  assert.ok(root);
});

test("a FAILED `node` command in VS Code's terminal is explained from the exact output, once", async (t) => {
  const { bridge, write, chatPrompts, done } = await setup(t);
  const hello = write("lessons/01-hello/hello.js", HELLO_WITH_PRINT);
  const output = "C:\\x\\hello.js:6\nprint(a);\n^\n\nReferenceError: print is not defined\n    at Object.<anonymous> (hello.js:6:1)";
  const run = { commandLine: "node hello.js", cwd: path.dirname(hello), exitCode: 1, output };
  // M2 Step 3 (D2): only a run from the window you're in, inside its workspace, is explained (the extension always
  // sends its workspace folders with the editor context).
  await call(bridge, { route: "/context", body: { file: hello, content: HELLO_WITH_PRINT, workspaceFolders: [path.dirname(hello)] } });

  assert.equal((await call(bridge, { route: "/terminal", body: run })).status, 200);
  await waitFor(() => done().length === 1, 5000, "the terminal explanation");
  const job = done()[0];
  assert.equal(job.kind, "terminal");
  assert.equal(job.title, "Your command failed: node hello.js");
  assert.equal(job.fixLine, 6);
  const prompt = chatPrompts().at(-1);
  assert.match(prompt, /ReferenceError: print is not defined/);
  assert.match(prompt, /The file the error points to \(lessons\/01-hello\/hello\.js\)/);

  await call(bridge, { route: "/terminal", body: run }); // the same error again
  await call(bridge, { route: "/terminal", body: { ...run, exitCode: 0, output: "Hello" } }); // a success
  await call(bridge, { route: "/terminal", body: { ...run, output: "some warning without an error" } });
  await sleep(300);
  assert.equal(done().length, 1, "no repeat, no explanation for success or non-errors");
});

test("'Explain this function' teaches (doesn't rewrite) and numbers lines from the function's real position", async (t) => {
  const { bridge, write, chatPrompts, done } = await setup(t);
  const hello = write("lessons/01-hello/hello.js", HELLO_WITH_PRINT);
  await call(bridge, {
    route: "/command",
    body: { command: "explain", file: hello, name: "greet", code: 'function greet(name) {\n  return "Hello, " + name + "!";\n}', startLine: 14 },
  });
  await waitFor(() => done().length === 1, 5000, "the explanation");
  assert.equal(done()[0].kind, "explain");
  assert.equal(done()[0].title, "Explaining greet");
  const prompt = chatPrompts().at(-1);
  assert.match(prompt, /Teach it, don't rewrite it/);
  assert.match(prompt, / 14\| function greet\(name\)/);
});

test("'Review this file' checks the UNSAVED editor content; 'Full review' gives Engineering mode", async (t) => {
  const { bridge, write, done } = await setup(t);
  const hello = write("lessons/01-hello/hello.js", 'console.log("saved");\n');
  // M2 Step 3: the unsaved content comes from the shared editor state (the extension sends it first), never from the
  // command's own copy: a copy in the command alone isn't used.
  await call(bridge, { route: "/context", body: { file: hello, content: HELLO_WITH_PRINT, dirty: true } });
  await call(bridge, { route: "/command", body: { command: "review", file: hello, content: "THE_COMMAND_COPY_IS_IGNORED" } });
  await waitFor(() => done().length === 1, 5000, "the review");
  assert.equal(done()[0].evidence.headline, "ReferenceError: print is not defined · unsaved changes · reported by the sandboxed run");
  assert.equal(done()[0].reviewMode, "learning");

  fake.respond = () => "### A. Your current code\nPrints.\n### B. Review\n- [Optional] ok\n### C. Senior engineer's implementation\n```js\nconsole.log(\"Hello\");\n```\n### D. Explanation of changes\n-\n### E. Alternative approaches\nNot needed here.\n### F. Practical exercise\nNone.\nSAY: Done.";
  await call(bridge, { route: "/command", body: { command: "full-review", file: hello, content: HELLO_WITH_PRINT } });
  await waitFor(() => done().length === 2, 5000, "the full review");
  assert.equal(done()[1].reviewMode, "engineering");
  assert.equal(done()[1].implementationCheck.ok, true);
});

test("a guided session plans small steps and keeps the important code for YOU to write", async (t) => {
  const { bridge, chatPrompts, done } = await setup(t);
  fake.respond = () => "GOAL: Find the biggest number.\nPLAN: 1. Loop 2. Compare\nCONCEPTS: loops\nSTEP 1: Start with a variable.\n```js\nfunction biggest(list) {\n  let max = list[0];\n  for (const n of list) if (n > max) max = n;\n  return max;\n}\n```\nTEST IT: Try [3, 9, 2].\nSAY: Let's start with step one.";
  await call(bridge, { route: "/command", body: { command: "guided-session", goal: "a function that finds the biggest number in a list" } });
  await waitFor(() => done().length === 1, 5000, "the guided session");
  const job = done()[0];
  assert.equal(job.kind, "guided");
  assert.doesNotMatch(job.answer, /let max = list\[0\]/, "the solution was hidden");
  assert.match(chatPrompts().at(-1), /STEP 1:/);
});

test("files outside CODE_HERO are only used when VS Code shares them as the active file (M2 Step 3: a command's own copy isn't enough)", async (t) => {
  const { bridge } = await setup(t);
  const outside = path.join(os.tmpdir(), "somewhere-else", "app.js");
  const refused = await call(bridge, { route: "/command", body: { command: "review", file: outside } });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /needs the file's content/);
  const copyOnly = await call(bridge, { route: "/command", body: { command: "review", file: outside, content: "const x = 1;\n" } });
  assert.equal(copyOnly.status, 400, "the command's own copy isn't validated context");
  await call(bridge, { route: "/context", body: { file: outside, content: "const x = 1;\n" } });
  const accepted = await call(bridge, { route: "/command", body: { command: "review", file: outside } });
  assert.equal(accepted.status, 200, "(control: shared as the active file, it's used)");
  const unknown = await call(bridge, { route: "/command", body: { command: "delete-everything" } });
  assert.equal(unknown.status, 400);
});

test("the 💡 Explain button explains VS Code's real problem and highlights its line", async (t) => {
  const { bridge, mentor, write, chatPrompts, done } = await setup(t);
  const hello = write("lessons/01-hello/hello.js", HELLO_WITH_PRINT);
  await call(bridge, {
    route: "/context",
    body: { file: hello, content: HELLO_WITH_PRINT, diagnostics: [{ line: 6, severity: "error", message: "Cannot find name 'print'.", source: "ts", code: "2304" }] },
  });
  await mentor.explainCurrentProblem();
  const job = done().at(-1);
  assert.equal(job.kind, "problem");
  assert.equal(job.fixLine, 6);
  assert.match(chatPrompts().at(-1), /Line 6 \(error\): Cannot find name 'print'\. \[ts 2304\]/);
});

test("Kiritan knows when VS Code connects and disconnects", async (t) => {
  const { bridge, events } = await setup(t, { vscode: { disconnectAfterSeconds: 0.5 } });
  await call(bridge, { method: "GET", route: "/health" });
  assert.ok(events.some((e) => e.type === "editor-connection" && e.data.connected === true));
  await waitFor(() => events.some((e) => e.type === "editor-connection" && e.data.connected === false), 5000, "disconnect");
});

test("bad editor data is cleaned up instead of trusted", async (t) => {
  const { bridge, mentor } = await setup(t);
  const res = await call(bridge, {
    route: "/context",
    body: { file: "C:\\x\\a.js", content: 42, diagnostics: [{ line: "six", message: "x" }, { line: 2, severity: "boom", message: "ok" }], cursor: { line: -3 } },
  });
  assert.equal(res.status, 200);
  assert.equal(mentor.editor.content, null);
  assert.deepEqual(mentor.editor.diagnostics, [{ line: 2, severity: "warning", message: "ok", source: "", code: "" }]);
  assert.equal(mentor.editor.cursor.line, null);
  assert.equal((await call(bridge, { route: "/context", body: { content: "no file" } })).status, 400);
});

// ---------- Phase 4.5: Code with me over the bridge ----------

test("Code with me: VS Code's 'Fix this' → a proposal arrives on the waiting /events request → Accept in VS Code is reported back", async (t) => {
  const { CoWorker } = await import("../cowork.js");
  const { bridge, mentor, write } = await setup(t, { watchFolders: ["lessons", "projects"] });
  new CoWorker(mentor);
  const file = write("projects/calc/math.js", "function add(a, b) {\n  return a - b;\n}\nmodule.exports = { add };\n");
  fake.respond = () => "PLAN: Use + in add.\nFILE: projects/calc/math.js\n```js\nfunction add(a, b) {\n  return a + b;\n}\nmodule.exports = { add };\n```\nSAY: Fixed the operator.";

  assert.equal((await call(bridge, { method: "GET", route: "/events?after=0", token: "wrong" })).status, 401, "the event channel needs the token too");
  const start = await call(bridge, { method: "GET", route: "/events?after=-1" });
  assert.deepEqual(start.body.events, [], "a new extension starts from now, not from old events");
  mentor.editorConnected = true;
  const waiting = call(bridge, { method: "GET", route: `/events?after=${start.body.seq}` }); // the extension's long request
  const fix = await call(bridge, { route: "/command", body: { command: "fix", file } });
  assert.equal(fix.status, 200);
  const got = await waiting;
  assert.equal(got.body.events[0].type, "proposal", "the waiting request woke up with the proposal");
  const proposal = got.body.events[0].data;
  assert.match(proposal.files[0].after, /a \+ b/);
  assert.match(proposal.checks.join(" "), /Syntax checked/);

  const answer = await call(bridge, { route: "/proposal", body: { id: proposal.id, action: "applied" } });
  assert.equal(answer.status, 200);
  assert.equal(mentor.coworker.proposals.get(proposal.id).status, "applied");
});

test("Code with me: in lessons/, VS Code gets the 'hint first or write it?' question, and can answer it", async (t) => {
  const { CoWorker } = await import("../cowork.js");
  const { bridge, mentor, write } = await setup(t, { watchFolders: ["lessons", "projects"] });
  new CoWorker(mentor);
  const file = write("lessons/x/a.js", "print(1);\n");
  mentor.editorConnected = true;
  const start = await call(bridge, { method: "GET", route: "/events?after=-1" });
  const fix = await call(bridge, { route: "/command", body: { command: "fix", file } });
  assert.deepEqual(fix.body, { ok: true, gated: true });
  const events = await call(bridge, { method: "GET", route: `/events?after=${start.body.seq}` });
  assert.equal(events.body.events[0].type, "gate");
  fake.respond = () => "PLAN: console.log.\nFILE: lessons/x/a.js\n```js\nconsole.log(1);\n```\nSAY: ok";
  const answer = await call(bridge, { route: "/command", body: { command: "code-gate", answer: "write" } });
  assert.equal(answer.status, 200);
  await waitFor(() => [...mentor.coworker.proposals.values()].length === 1, 5000, "proposal");
  assert.match([...mentor.coworker.proposals.values()][0].checks.at(-1).label, /ran with no errors/, "lesson code is run to check it");
});
