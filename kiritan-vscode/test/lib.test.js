// Tests for the extension's logic (privacy filters, diagnostics, terminal cleanup, finding functions).
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const lib = require("../lib");

test("secret files are never shared", () => {
  const blocked = [
    "C:\\proj\\.env", "C:\\proj\\.env.local", "/home/a/.npmrc", "C:\\Users\\a\\.ssh\\config",
    "C:\\keys\\server.pem", "C:\\keys\\id_rsa", "C:\\a\\credentials.json", "C:\\a\\secrets.yaml",
    "C:\\a\\.aws\\credentials", "C:\\a\\my-passwords.txt", "C:\\a\\app.key",
  ];
  for (const fsPath of blocked) {
    assert.equal(lib.shareableDocument({ scheme: "file", fsPath, length: 10, maxBytes: 100 }).ok, false, fsPath);
  }
  const allowed = lib.shareableDocument({ scheme: "file", fsPath: "C:\\CODE_HERO\\lessons\\hello.js", length: 10, maxBytes: 100 });
  assert.deepEqual(allowed, { ok: true, tooBig: false });
  assert.equal(lib.shareableDocument({ scheme: "untitled", fsPath: "Untitled-1", length: 1, maxBytes: 100 }).ok, false);
  assert.equal(lib.shareableDocument({ scheme: "output", fsPath: "x", length: 1, maxBytes: 100 }).ok, false);
  assert.equal(lib.shareableDocument({ scheme: "file", fsPath: "C:\\big.js", length: 200, maxBytes: 100 }).tooBig, true);
});

test("diagnostics: errors and warnings only, sorted, 1-based lines", () => {
  const result = lib.summarizeDiagnostics([
    { line: 9, severity: 1, message: "unused", source: "ts", code: 6133 },
    { line: 5, severity: 0, message: "Cannot find name 'print'.", source: "ts", code: 2304 },
    { line: 2, severity: 3, message: "hint only" },
    { line: 1, severity: 2, message: "info only" },
  ]);
  assert.deepEqual(result, [
    { line: 6, severity: "error", message: "Cannot find name 'print'.", source: "ts", code: "2304" },
    { line: 10, severity: "warning", message: "unused", source: "ts", code: "6133" },
  ]);
});

test("the same context gives the same fingerprint; any real change gives a new one", () => {
  const base = { file: "a.js", content: "x", dirty: false, cursor: { line: 1, character: 5 }, selection: null, diagnostics: [] };
  assert.equal(lib.hashContext(base), lib.hashContext({ ...base, cursor: { line: 1, character: 9 } }), "moving along the same line doesn't resend");
  assert.notEqual(lib.hashContext(base), lib.hashContext({ ...base, content: "y" }));
  assert.notEqual(lib.hashContext(base), lib.hashContext({ ...base, cursor: { line: 2, character: 1 } }));
});

test("only coding commands are shared, and never ones that look like they contain secrets", () => {
  for (const cmd of ["node hello.js", "npm test", "npx vitest", "python app.py", "py -3 a.py", "\"C:\\Program Files\\nodejs\\node.exe\" x.js", "& \"C:\\Program Files\\nodejs\\node.exe\" x.js", "& node a.js"]) {
    assert.equal(lib.isShareableCommand(cmd), true, cmd);
  }
  for (const cmd of ["git push", "ssh me@server", "curl https://x", "ls", "", "node app.js --password=hunter2", "API_KEY=abc node a.js", "export TOKEN=x"]) {
    assert.equal(lib.isShareableCommand(cmd), false, cmd);
  }
});

test("terminal output loses colors and hidden markers, handles \\r, and keeps the end", () => {
  const raw = "\x1b]633;C\x07\x1b[31mReferenceError\x1b[0m: print is not defined\r\nDownloading 10%\rDownloading 100%\r\n";
  assert.equal(lib.cleanTerminalOutput(raw), "ReferenceError: print is not defined\nDownloading 100%");
  assert.equal(lib.cleanTerminalOutput("a".repeat(50) + "END", 10), "aaaaaaaEND");
});

test("finds the innermost function around the cursor, including arrow functions", () => {
  const range = (a, b) => ({ start: { line: a, character: 0 }, end: { line: b, character: 1 } });
  const symbols = lib.normalizeSymbols([
    { name: "greet", kind: 11, range: range(0, 4), children: [{ name: "inner", kind: 11, range: range(1, 2), children: [] }] },
    { name: "total", kind: 13, range: range(6, 6), children: [] },
    { name: "double", kind: 13, range: range(8, 10), children: [] },
    { name: "Old", kind: 4, location: { range: range(12, 20) } },
  ]);
  assert.equal(lib.findEnclosingFunction(symbols, { line: 3, character: 2 }).name, "greet");
  assert.equal(lib.findEnclosingFunction(symbols, { line: 1, character: 3 }).name, "inner");
  assert.equal(lib.findEnclosingFunction(symbols, { line: 9, character: 0 }).name, "double");
  assert.equal(lib.findEnclosingFunction(symbols, { line: 6, character: 0 }), null, "a one-line constant isn't a function");
  assert.equal(lib.findEnclosingFunction(symbols, { line: 15, character: 0 }), null, "a class isn't a function");
});

// Phase 4.5: Code with me
test("'Write this for me' uses the selection, or the comment on or just above the cursor line", () => {
  assert.equal(lib.instructionAt("// returns the biggest number\n\nx", 1), "returns the biggest number");
  assert.equal(lib.instructionAt("a\r\n  // sum of a list\r\n", 3), "sum of a list", "the line above the cursor counts, and Windows line endings work");
  assert.equal(lib.instructionAt("/* greet someone by name */\n", 1), "greet someone by name");
  assert.equal(lib.instructionAt("x", 1, "  function max(list) {}  "), "function max(list) {}");
  assert.equal(lib.instructionAt("const x = 1;", 1), "", "plain code is not an instruction");
  assert.equal(lib.instructionAt("// ok", 1), "", "too short to be an instruction");
});

test("proposals are only applied inside the workspace, never to secret files", () => {
  const folders = ["C:\\Users\\a\\CODE_HERO"];
  assert.equal(lib.canApplyTo("C:\\Users\\a\\CODE_HERO\\projects\\x.js", folders), true);
  assert.equal(lib.canApplyTo("c:\\users\\a\\code_hero\\lessons\\y.js", folders), true, "Windows paths ignore case");
  assert.equal(lib.canApplyTo("C:\\Users\\a\\Other\\x.js", folders), false);
  assert.equal(lib.canApplyTo("C:\\Users\\a\\CODE_HERO_evil\\x.js", folders), false, "a folder with a similar name doesn't count");
  assert.equal(lib.canApplyTo("C:\\Users\\a\\CODE_HERO\\.env", folders), false);
  assert.equal(lib.canApplyTo("C:\\Users\\a\\CODE_HERO\\keys\\server.pem", folders), false);
});

// ---------- M2 Step 2: protocol 2 ----------

const crypto = require("node:crypto");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const sha256 = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");
const EXTENSION_SOURCE = fs.readFileSync(path.join(__dirname, "..", "extension.js"), "utf8");

test("session ids: 32 lowercase hex characters (128 random bits), a new one each time (each window run)", () => {
  const a = lib.newSessionId();
  const b = lib.newSessionId();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, b);
  assert.match(EXTENSION_SOURCE, /function activate\(context\) \{\n  session = lib\.newSessionId\(\);/, "activate() (every window start or reload) makes a new one");
});

test("the state channel numbers messages 1, 2, 3 and sends each only after the previous one finished, even when posted at once", async () => {
  const started = [];
  const finishers = [];
  const send = (route, body) => new Promise((resolve) => { started.push({ route, seq: body.seq }); finishers.push(() => resolve({ ok: true, status: 200, body: { applied: true } })); });
  const channel = lib.createStateChannel({ session: "a".repeat(32), send, now: () => 1234 });
  const results = [channel.post("/focus", { focused: true }), channel.post("/context", { state: "none" }), channel.post("/terminal", { commandLine: "node a.js" })];
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(started, [{ route: "/focus", seq: 1 }], "only the first is on its way");
  finishers[0]();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(started.map((s) => s.seq), [1, 2], "the second starts only after the first finished");
  finishers[1]();
  await new Promise((r) => setImmediate(r));
  finishers[2]();
  await Promise.all(results);
  assert.deepEqual(started.map((s) => `${s.route}#${s.seq}`), ["/focus#1", "/context#2", "/terminal#3"]);
  assert.equal(channel.lastSeq(), 3);
});

test("the state channel: the envelope can't be overwritten by a body, a failed send doesn't block the next, and a reload starts over", async () => {
  const bodies = [];
  let fail = true;
  const send = async (route, body) => {
    bodies.push(body);
    if (fail) { fail = false; throw new Error("Kiritan isn't running"); }
    return { ok: true, status: 200, body: {} };
  };
  const channel = lib.createStateChannel({ session: "b".repeat(32), send, now: () => 99 });
  await assert.rejects(channel.post("/context", { state: "none", session: "f".repeat(32), seq: 999, protocol: 1 }));
  await channel.post("/context", { state: "none" });
  assert.deepEqual(bodies.map((b) => [b.protocol, b.session, b.seq, b.sentAt]), [[2, "b".repeat(32), 1, 99], [2, "b".repeat(32), 2, 99]]);
  const reloaded = lib.createStateChannel({ send, now: () => 99 });
  await reloaded.post("/focus", { focused: true });
  assert.notEqual(bodies.at(-1).session, "b".repeat(32), "a new window run has a new session...");
  assert.equal(bodies.at(-1).seq, 1, "...whose numbers start again at 1 (never compared with the old session's)");
});

const fileDoc = (over = {}) => ({ scheme: "file", fsPath: "C:\\CODE_HERO\\lessons\\app.js", uri: "file:///c%3A/CODE_HERO/lessons/app.js", text: "const é = 1;\n", languageId: "javascript", isDirty: false, exists: true, ...over });

test("describeEditor: secret files, untitled and other non-file documents are 'unshared' with NO path and NO content", () => {
  for (const [label, doc, reason] of [
    [".env", fileDoc({ fsPath: "C:\\CODE_HERO\\projects\\shop\\.env", uri: "file:///c%3A/CODE_HERO/projects/shop/.env", text: "SECRET_ENV_MARKER=1" }), "sensitive"],
    ["a key file", fileDoc({ fsPath: "C:\\keys\\server.pem", text: "PEM_MARKER" }), "sensitive"],
    ["a file in .ssh", fileDoc({ fsPath: "C:\\Users\\a\\.ssh\\config", text: "SSH_MARKER" }), "sensitive"],
    ["untitled", { scheme: "untitled", fsPath: "Untitled-1", text: "UNTITLED_MARKER" }, "not-a-file"],
    ["the output panel", { scheme: "output", fsPath: "extension-output-1", text: "OUTPUT_MARKER" }, "not-a-file"],
    ["a Kiritan proposal diff", { scheme: "kiritan-proposal", fsPath: "/app.js.after", text: "PROPOSAL_MARKER" }, "not-a-file"],
  ]) {
    const body = lib.describeEditor({ doc, maxBytes: 1000, workspaceFolders: ["C:\\CODE_HERO"] });
    assert.deepEqual(body, { state: "unshared", reason, workspaceFolders: ["C:\\CODE_HERO"] }, label);
    assert.doesNotMatch(JSON.stringify(body), /MARKER|\.env|pem|ssh|Untitled/, `${label}: nothing about it is sent`);
  }
});

test("describeEditor: no editor → none; paused → unshared 'paused' (nothing else); deleted → exists:false with no content", () => {
  assert.deepEqual(lib.describeEditor({ doc: null, workspaceFolders: ["C:\\w"] }), { state: "none", workspaceFolders: ["C:\\w"] });
  assert.deepEqual(lib.describeEditor({ paused: true, doc: fileDoc(), maxBytes: 1000 }), { state: "unshared", reason: "paused" });
  const gone = lib.describeEditor({ doc: fileDoc({ exists: false, text: "DELETED_MARKER" }), maxBytes: 1000 });
  assert.equal(gone.state, "live");
  assert.equal(gone.exists, false);
  assert.equal(gone.uri, "file:///c%3A/CODE_HERO/lessons/app.js");
  assert.doesNotMatch(JSON.stringify(gone), /DELETED_MARKER/);
  assert.equal("content" in gone, false);
});

test("describeEditor: a live file carries its URI, its content's SHA-256 and its size in UTF-8 bytes; too big → name and size only", () => {
  const doc = fileDoc();
  const body = lib.describeEditor({ doc, maxBytes: 1000, cursor: { line: 1, character: 7 }, selection: { startLine: 1, endLine: 1, text: "é" }, diagnostics: [], workspaceFolders: ["C:\\CODE_HERO"], appName: "Visual Studio Code" });
  assert.equal(body.state, "live");
  assert.equal(body.file, doc.fsPath);
  assert.equal(body.uri, doc.uri);
  assert.equal(body.content, doc.text);
  assert.equal(body.contentHash, sha256(doc.text));
  assert.equal(body.bytes, Buffer.byteLength(doc.text, "utf8"));
  assert.notEqual(body.bytes, doc.text.length, "(the size is in UTF-8 bytes: 'é' is 2 bytes)");
  const big = lib.describeEditor({ doc: fileDoc({ text: "x".repeat(2000) }), maxBytes: 1000 });
  assert.equal(big.content, null);
  assert.equal(big.contentHash, null);
  assert.equal(big.bytes, 2000);
});

test("the fingerprint tells every state apart, so each change of state is sent once", () => {
  const doc = fileDoc();
  const states = [
    lib.describeEditor({ doc, maxBytes: 1000 }),
    lib.describeEditor({ doc: fileDoc({ exists: false }), maxBytes: 1000 }),
    lib.describeEditor({ doc: fileDoc({ fsPath: "C:\\p\\.env" }), maxBytes: 1000 }),
    lib.describeEditor({ doc: { scheme: "untitled", fsPath: "Untitled-1" }, maxBytes: 1000 }),
    lib.describeEditor({ doc: null }),
    lib.describeEditor({ paused: true }),
  ];
  assert.equal(new Set(states.map(lib.hashContext)).size, states.length);
  assert.equal(lib.hashContext(lib.describeEditor({ doc, maxBytes: 1000 })), lib.hashContext(states[0]), "the same state twice: the same fingerprint");
});

test("initialFocus: the window's real focus; a dedicated TEST instance may be told to count as focused, your normal VS Code never", () => {
  assert.equal(lib.initialFocus({}, true), true);
  assert.equal(lib.initialFocus({}, false), false);
  assert.equal(lib.initialFocus({ KIRITAN_TEST_FOCUS: "assume-focused" }, false), false, "not without the test instance's bridge file");
  assert.equal(lib.initialFocus({ KIRITAN_TEST_FOCUS: "assume-focused", KIRITAN_BRIDGE_FILE: "relative\\bridge.json" }, false), false);
  assert.equal(lib.initialFocus({ KIRITAN_TEST_FOCUS: "yes", KIRITAN_BRIDGE_FILE: "C:\\Temp\\t\\bridge.json" }, false), false);
  assert.equal(lib.initialFocus({ KIRITAN_TEST_FOCUS: "assume-focused", KIRITAN_BRIDGE_FILE: "C:\\Temp\\t\\bridge.json" }, false), true);
});

test("every request names the window's session (X-Kiritan-Session) next to the token; no bridge file means no request", async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, session: req.headers["x-kiritan-session"], auth: req.headers.authorization, body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, applied: true }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const info = { port: server.address().port, token: "t".repeat(64) };
  const session = lib.newSessionId();
  assert.deepEqual(await lib.bridgeRequest(info, "GET", "/health", undefined, { session }), { ok: true, status: 200, body: { ok: true, applied: true } });
  await lib.bridgeRequest(info, "POST", "/context", { state: "none" }, { session });
  assert.deepEqual(seen.map((s) => [s.method, s.url, s.session, s.auth]), [["GET", "/health", session, `Bearer ${info.token}`], ["POST", "/context", session, `Bearer ${info.token}`]]);
  assert.deepEqual(JSON.parse(seen[1].body), { state: "none" });
  assert.deepEqual(await lib.bridgeRequest(null, "GET", "/health"), { ok: false, status: 0, body: null });
});

test("the extension sends every state message through the channel, every request with the session, and 'none' when the window closes", () => {
  const src = EXTENSION_SOURCE;
  assert.match(src, /channel\.post\("\/context", ctx\)/);
  assert.match(src, /channel\.post\("\/focus", focused \?/);
  assert.match(src, /channel\.post\("\/terminal", body\)/);
  assert.doesNotMatch(src, /request\("POST", "\/(context|focus|terminal)"/, "never around the channel");
  assert.match(src, /lib\.bridgeRequest\(readBridge\(\), method, route, body, \{ session,/);
  assert.match(src, /onDidChangeWindowState\(\(state\) => sendFocus\(state\.focused\)\)/);
  assert.match(src, /function deactivate\(\) \{[\s\S]*?channel\.post\("\/context", \{ state: "none" \}\)/);
  assert.doesNotMatch(src, /require\("node:http"\)/, "all requests go through lib.bridgeRequest");
  // M2 Step 3: Kiritan uses the shared (validated) editor state, never a command's own copy, so every command that
  // carries a file sends the current state first.
  for (const command of ["explain", "teach", "guided-session"]) {
    assert.match(src, new RegExp(`await sendContext\\(\\);[^\\n]*\\n\\s*await sendCommand\\("${command}"`), `"${command}" sends the context first`);
  }
  assert.match(src, /async function reviewFile\(command\) \{[\s\S]*?await sendContext\(\);[^\n]*\n\s*await sendCommand\(command, payload\);/, "review sends the context first");
});

test("bridge file: normally ~/.code-hero/bridge.json; a dedicated test instance's KIRITAN_BRIDGE_FILE only when it's an absolute path", () => {
  const home = "C:\\Users\\someone";
  const normal = "C:\\Users\\someone\\.code-hero\\bridge.json";
  assert.equal(lib.bridgeFilePath({}, home), normal);
  assert.equal(lib.bridgeFilePath({ KIRITAN_BRIDGE_FILE: "C:\\Temp\\kiritan-e2e\\bridge.json" }, home), "C:\\Temp\\kiritan-e2e\\bridge.json");
  assert.equal(lib.bridgeFilePath({ KIRITAN_BRIDGE_FILE: "relative\\bridge.json" }, home), normal, "a relative path is ignored");
  assert.equal(lib.bridgeFilePath({ KIRITAN_BRIDGE_FILE: "   " }, home), normal, "an empty value is ignored");
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "extension.js"), "utf8");
  assert.match(source, /const BRIDGE_FILE = lib\.bridgeFilePath\(process\.env, os\.homedir\(\)\);/, "the extension uses it");
});
