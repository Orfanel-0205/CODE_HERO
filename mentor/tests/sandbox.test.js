// M0 Step 4: the sandbox (tier T1). Every test runs REAL sandboxed Node processes in its own temporary folders.
// Node's permission model is a seat belt and the preload is accident prevention: these tests check that the
// seat belt is fastened, not that the car is armored. Fake secrets are built at runtime.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Sandbox, SANDBOX_USER, findDenials, resolveExecutable } from "../sandbox.js";
import { aclProblems, windowsAcl } from "../audit.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..");

function setup(t, options = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-sandbox-test-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "root");
  const sandbox = new Sandbox({ root, ...options });
  return { base, root, sandbox };
}
const runCode = (sandbox, code, extra = {}) => sandbox.run({ files: [{ path: "main.js", content: code }], args: ["main.js"], ...extra });
const runsLeft = (root) => fs.readdirSync(root).filter((n) => n.startsWith("run-")).length;

test("the self-test tries every forbidden action and passes on this machine (Node 24 with --permission)", async (t) => {
  const { sandbox } = setup(t);
  const result = await sandbox.selfTest();
  assert.equal(result.ok, true, result.reason);
  assert.match(result.node, /^2[4-9]\.|^[3-9]\d\./);
  assert.ok(result.checks.length >= 14);
  for (const c of result.checks) assert.equal(c.ok, true, `${c.name}: ${c.got}`);
  assert.equal(await sandbox.selfTest(), result, "cached: it runs once");
});

test("a normal run: the real error, tidy paths (no folders from your PC), and nothing left behind", async (t) => {
  const { root, sandbox } = setup(t);
  const r = await runCode(sandbox, 'console.log("first line");\nprint("hi");\n');
  assert.equal(r.ran, true);
  assert.equal(r.ok, false);
  assert.equal(r.error, "ReferenceError: print is not defined");
  assert.match(r.output, /^first line/);
  assert.match(r.output, /main\.js:2/);
  assert.ok(!r.output.includes(root) && !r.output.toLowerCase().includes(os.homedir().toLowerCase()), r.output);
  assert.deepEqual(r.denials, []);
  assert.equal(runsLeft(root), 0, "the run folder is deleted afterwards");
});

test("files: read and write outside, and changing the sandbox's own helpers, are blocked and NAMED", async (t) => {
  const { base, root, sandbox } = setup(t);
  const secretFile = path.join(base, "private.txt");
  fs.writeFileSync(secretFile, "not for the sandbox");
  const read = await runCode(sandbox, `console.log(require("fs").readFileSync(${JSON.stringify(secretFile)}, "utf8"));`);
  assert.deepEqual(read.denials, ["it tried to read a file outside its sandbox"]);
  assert.ok(!read.output.includes("not for the sandbox"));
  const target = path.join(base, "written.txt");
  const write = await runCode(sandbox, `require("fs").writeFileSync(${JSON.stringify(target)}, "x");`);
  assert.deepEqual(write.denials, ["it tried to write outside its sandbox"]);
  assert.equal(fs.existsSync(target), false);
  const helper = await runCode(sandbox, 'require("fs").writeFileSync(require("path").join(__dirname, "..", ".kiritan", "no-network.cjs"), "");');
  assert.deepEqual(helper.denials, ["it tried to write outside its sandbox"], "the preload can't be overwritten on disk");
  const inside = await runCode(sandbox, 'require("fs").writeFileSync("notes.txt", "ok"); console.log(require("fs").readFileSync("notes.txt", "utf8"));');
  assert.deepEqual([inside.ok, inside.output], [true, "ok"], "its own work folder is writable");
  assert.equal(runsLeft(root), 0);
});

test("programs, workers, native code and Node internals are blocked by the permission model", async (t) => {
  const { sandbox } = setup(t);
  assert.deepEqual((await runCode(sandbox, 'require("child_process").execFileSync(process.execPath, ["-v"]);')).denials, ["it tried to start another program"]);
  assert.deepEqual((await runCode(sandbox, 'new (require("worker_threads").Worker)("1", { eval: true });')).denials, ["it tried to start a worker thread"]);
  assert.deepEqual((await runCode(sandbox, 'process.dlopen({ exports: {} }, "C:/Windows/System32/kernel32.dll");')).denials, ["it tried to load native code"]);
  assert.match((await runCode(sandbox, 'process.binding("fs");')).stderr, /ERR_ACCESS_DENIED/);
});

test("the network is blocked FROM JAVASCRIPT (accident prevention, not isolation): require, import, fetch, WebSocket", async (t) => {
  const { sandbox } = setup(t);
  for (const code of ['require("http").get("http://127.0.0.1:9");', 'require("node:net").connect(9, "127.0.0.1");', "import('node:https');", 'fetch("http://127.0.0.1:9");', 'new WebSocket("ws://127.0.0.1:9");', 'process.getBuiltinModule("dgram");', 'require("module").Module._load("dns");']) {
    const r = await runCode(sandbox, code.startsWith("import") ? `(async () => { await ${code} })().catch((e) => { console.error(e.stack); process.exit(1); });` : code);
    assert.deepEqual(r.denials, ["it tried to use the network"], code);
  }
  const hook = await runCode(sandbox, 'require("node:module").registerHooks({ resolve: (s, c, next) => next(s, c) });');
  assert.deepEqual(hook.denials, ["it tried to change how modules load"], "a second hook could undo the block, so adding hooks is blocked");
});

test("signals and debugging: sandboxed code can't stop or debug another process (it could, before the preload)", async (t) => {
  const { sandbox } = setup(t);
  const victim = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  t.after(() => victim.kill());
  const kill = await runCode(sandbox, `process.kill(${victim.pid});`);
  assert.deepEqual(kill.denials, ["it tried to signal another process"]);
  assert.doesNotThrow(() => process.kill(victim.pid, 0), "the other process is still alive");
  assert.deepEqual((await runCode(sandbox, "process.kill(process.ppid, 0);")).denials, ["it tried to signal another process"], "not even Kiritan (its parent)");
  assert.deepEqual((await runCode(sandbox, "process._debugProcess(process.ppid);")).denials, ["it tried to debug a process"]);
  assert.deepEqual((await runCode(sandbox, "process.kill(process.pid, 0); console.log('own pid ok');")).output, "own pid ok", "signals to itself still work");
});

test("environment: a secret in Kiritan's environment is invisible, and Windows' variables are neutral (not your user name)", async (t) => {
  const { sandbox } = setup(t);
  const fake = ["gsk", "SANDBOXCANARY".repeat(3)].join("_");
  process.env.KIRITAN_TEST_SECRET = fake;
  t.after(() => { delete process.env.KIRITAN_TEST_SECRET; });
  const r = await runCode(sandbox, 'console.log(JSON.stringify({ env: process.env, home: require("os").homedir() }));');
  const seen = JSON.parse(r.stdout);
  assert.ok(!r.stdout.includes(fake), "the parent's secret never reaches the sandbox");
  assert.equal(seen.env.USERNAME, SANDBOX_USER);
  assert.equal(seen.env.NODE_OPTIONS, undefined);
  assert.notEqual(seen.home.toLowerCase(), os.homedir().toLowerCase(), "the home folder is inside the sandbox");
  assert.deepEqual(Object.keys(seen.env).map((k) => k.toUpperCase()).sort(), ["HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "PATH", "SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "TMP", "USERDOMAIN", "USERNAME", "USERPROFILE", "WINDIR"]);
});

test("copying files: a JUNCTION in the source folder, files outside it, bad paths, types and sizes are all refused", async (t) => {
  const { base, root, sandbox } = setup(t, { maxFileBytes: 2000 });
  const src = path.join(base, "lesson");
  const elsewhere = path.join(base, "elsewhere");
  fs.mkdirSync(src);
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(src, "ok.js"), "console.log('copied by content');\n");
  fs.writeFileSync(path.join(elsewhere, "secret.js"), "module.exports = 'private';\n");
  fs.symlinkSync(elsewhere, path.join(src, "link"), "junction"); // no admin needed on Windows
  const refused = async (files, pattern) => {
    const r = await sandbox.run({ files, args: ["-e", "1"] });
    assert.equal(r.ran, false, JSON.stringify(r));
    assert.equal(r.refused, true);
    assert.match(r.reason, pattern);
  };
  await refused([{ path: "secret.js", from: path.join(src, "link", "secret.js"), sourceRoot: src }], /really lives outside its approved folder \(a link or junction\)/);
  await refused([{ path: "secret.js", from: path.join(elsewhere, "secret.js"), sourceRoot: src }], /really lives outside its approved folder/);
  await refused([{ path: "../escape.js", content: "1" }], /isn't a safe path/);
  await refused([{ path: "C:/Windows/x.js", content: "1" }], /isn't a safe path/);
  await refused([{ path: "tool.exe", content: "MZ" }], /\.exe aren't copied/);
  await refused([{ path: "big.js", content: "x".repeat(3000) }], /too big/);
  const ok = await sandbox.run({ files: [{ path: "ok.js", from: path.join(src, "ok.js"), sourceRoot: src }], args: ["ok.js"] });
  assert.deepEqual([ok.ok, ok.output], [true, "copied by content"]);
  assert.equal(runsLeft(root), 0);
});

test("nothing is copied back: changes inside the sandbox never reach your files", async (t) => {
  const { base, sandbox } = setup(t);
  const src = path.join(base, "lesson");
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, "data.json"), '{"score":1}\n');
  const r = await sandbox.run({ files: [{ path: "data.json", from: path.join(src, "data.json"), sourceRoot: src }, { path: "main.js", content: 'require("fs").writeFileSync("data.json", "{\\"score\\":999}"); console.log("changed the copy");' }], args: ["main.js"] });
  assert.equal(r.output, "changed the copy");
  assert.equal(fs.readFileSync(path.join(src, "data.json"), "utf8"), '{"score":1}\n', "your file is untouched");
});

test("limits: an infinite loop is stopped by the timeout, and too much output by the 1 MB cap", async (t) => {
  const { sandbox } = setup(t);
  const started = Date.now();
  const loop = await runCode(sandbox, "while (true) {}", { timeoutMs: 1500 });
  assert.equal(loop.timedOut, true);
  assert.ok(Date.now() - started < 6000, `stopped in ${Date.now() - started} ms`);
  const flood = await runCode(sandbox, 'const line = "x".repeat(1000); for (let i = 0; i < 5000; i++) console.log(line);');
  assert.deepEqual([flood.outputTooBig, flood.timedOut], [true, false]);
});

test("memory: the heap limit stops a heap bomb; the watchdog (best effort) stops a Buffer bomb the heap limit can't see", async (t) => {
  const { sandbox } = setup(t);
  const heap = await runCode(sandbox, "const a = []; while (true) a.push({ x: Math.random(), y: [1, 2, 3] });", { timeoutMs: 30000 });
  assert.equal(heap.ok, false);
  assert.equal(heap.heapLimit, true, heap.output.slice(-300));
  // Buffers live outside the V8 heap (measured in M0 design: 1 GB went through a 64 MB heap limit).
  const bomb = await runCode(sandbox, "const keep = []; const t = setInterval(() => { keep.push(Buffer.alloc(50 * 1024 * 1024, 1)); if (keep.length >= 60) { clearInterval(t); console.log('reached 3 GB'); } }, 100);", { timeoutMs: 30000 });
  assert.equal(bomb.memoryExceeded, true, `peak ${bomb.peakMemoryMB} MB, output: ${bomb.output}`);
  assert.ok(!bomb.output.includes("reached 3 GB"), "stopped long before 3 GB");
});

test("ONE test file per sandbox process: a real lesson test with the kit, using Kiritan's reporter", async (t) => {
  const { sandbox } = setup(t);
  const lessons = path.join(ROOT, "lessons");
  const lessonDir = path.join(lessons, "phase-1-javascript", "01-hello");
  const files = (learnerCode) => [
    { path: "lessons/_kit/kit.js", from: path.join(lessons, "_kit", "kit.js"), sourceRoot: lessons },
    { path: "lessons/phase-1-javascript/01-hello/tests/hello.test.js", from: path.join(lessonDir, "tests", "hello.test.js"), sourceRoot: lessons },
    { path: "lessons/phase-1-javascript/01-hello/tests/other.test.js", content: 'require("node:test")("[x] must not run", () => { throw new Error("ran"); });' },
    { path: "lessons/phase-1-javascript/01-hello/hello.js", content: learnerCode },
  ];
  const parse = (r) => r.stdout.split(/\r?\n/).filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
  const solution = fs.readFileSync(path.join(ROOT, "mentor", "tests", "fixtures", "solutions", "hello.js"), "utf8");
  const good = await sandbox.runTestFile({ files: files(solution), cwd: "lessons/phase-1-javascript/01-hello", testFile: "tests/hello.test.js" });
  const results = parse(good);
  assert.equal(results.length, 6, good.output);
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  assert.ok(!results.some((r) => r.name.includes("must not run")), "only the given test file ran");
  const bad = await sandbox.runTestFile({ files: files('print("Hello, CODE_HERO!");\n'), cwd: "lessons/phase-1-javascript/01-hello", testFile: "tests/hello.test.js" });
  assert.ok(parse(bad).some((r) => !r.ok), "the print bug fails its tests inside the sandbox too");
});

test("FAIL CLOSED: an 'old Node' that ignores permissions, or no Node at all, means nothing runs", async (t) => {
  class OldNodeSandbox extends Sandbox {
    permissionArgs() { return []; } // plays a Node that silently ignores --permission
  }
  const { root } = setup(t);
  const old = new OldNodeSandbox({ root });
  const test1 = await old.selfTest();
  assert.equal(test1.ok, false);
  assert.match(test1.reason, /reading a file outside the sandbox → allowed/);
  const r = await old.run({ files: [{ path: "main.js", content: "console.log('should not run')" }], args: ["main.js"] });
  assert.deepEqual([r.ran, r.failClosed], [false, true]);
  assert.match(r.reason, /The sandbox is unavailable, so nothing was run/);

  const missing = new Sandbox({ root, nodePath: path.join(root, "no-such-node.exe") });
  const test2 = await missing.selfTest();
  assert.equal(test2.ok, false);
  assert.match(test2.reason, /couldn't start/);
  assert.equal((await missing.run({ args: ["-e", "1"] })).failClosed, true);
});

test("Stop (an abort signal) ends a sandboxed run right away", async (t) => {
  const { sandbox } = setup(t);
  await sandbox.selfTest();
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 300);
  const started = Date.now();
  await assert.rejects(runCode(sandbox, "while (true) {}", { timeoutMs: 20000, signal: controller.signal }), { name: "AbortError" });
  assert.ok(Date.now() - started < 3000);
});

test("the sandbox folder is restricted to you + SYSTEM (REAL Windows ACLs); a widened folder is recreated restricted", { skip: process.platform !== "win32" }, async (t) => {
  const { root } = setup(t, {});
  const sid = windowsAcl.currentSid();
  const first = new Sandbox({ root, acl: windowsAcl });
  assert.equal((await first.selfTest()).ok, true);
  assert.deepEqual(aclProblems(windowsAcl.read(root), { userSid: sid, isDir: true }), []);
  execFileSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "icacls.exe"), [root, "/grant", "*S-1-1-0:(OI)(CI)R"], { stdio: "pipe" });
  assert.deepEqual(aclProblems(windowsAcl.read(root), { userSid: sid, isDir: true }), ["it also allows Everyone"]);
  const second = new Sandbox({ root, acl: windowsAcl });
  assert.equal((await second.selfTest()).ok, true);
  assert.deepEqual(aclProblems(windowsAcl.read(root), { userSid: sid, isDir: true }), [], "recreated with only you + SYSTEM");
});

test("helpers: denial messages in plain words, and 'node' resolved with Kiritan's PATH", () => {
  assert.deepEqual(findDenials("Error: Access to this API has been restricted. Use --allow-fs-write to manage permissions.\n  code: 'ERR_ACCESS_DENIED',\n  permission: 'FileSystemWrite',"), ["it tried to write outside its sandbox"]);
  assert.deepEqual(findDenials("Kiritan's sandbox blocked this: fetch (the network). Code in the sandbox..."), ["it tried to use the network"]);
  assert.deepEqual(findDenials("all fine"), []);
  assert.ok(path.isAbsolute(resolveExecutable("node")), "the sandbox's own PATH is empty, so Kiritan finds node first");
});
