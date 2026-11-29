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
