// verify.js must report REAL facts: the real error, real timeouts, and never run project files.
// M0 Step 5: every run happens in the sandbox; without one, nothing runs (fail closed).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { verifyFile, summarizeEvidence, describeEvidence, provedWorking, syntaxCheckCode, runSnippet, runNodeTests, isLessonFile } from "../verify.js";
import { Sandbox } from "../sandbox.js";
import { HELLO_WITH_PRINT } from "./helpers/incident.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-verify-"));
const sandbox = new Sandbox({ root: path.join(root, ".sandbox") });
const write = (rel, code) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, code);
  return file;
};
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test("regression: running the incident file reports the real 'ReferenceError: print is not defined'", async () => {
  const file = write("lessons/01-hello/hello.js", HELLO_WITH_PRINT);
  const evidence = await verifyFile(file, { root, sandbox });
  assert.equal(evidence.syntax.ok, true, "the syntax is fine, it's a runtime error");
  assert.equal(evidence.run.ok, false);
  assert.equal(evidence.run.error, "ReferenceError: print is not defined");
  assert.equal(provedWorking(evidence), false);
  assert.deepEqual(summarizeEvidence(evidence), { status: "error", headline: "ReferenceError: print is not defined · reported by the sandboxed run" });
  assert.match(describeEvidence(evidence, file), /Ran it \(node hello\.js\) in Kiritan's sandbox \(reported by the sandboxed run\)[\s\S]*Real output:[\s\S]*ReferenceError: print is not defined/);
  assert.doesNotMatch(evidence.run.output, new RegExp(root.replace(/\\/g, "\\\\")), "long folder paths are trimmed");
  assert.equal(evidence.run.sandboxed, true);
});

test("FAIL CLOSED: without a sandbox, nothing runs (lesson files, Kiritan's code, tests), and it says why", async () => {
  const file = write("lessons/01-hello/nosandbox.js", 'console.log("must not run");\n');
  const evidence = await verifyFile(file, { root });
  assert.equal(evidence.syntax.ok, true, "the syntax check only parses, so it still happens");
  assert.equal(evidence.run, null);
  assert.equal(evidence.notRun, true);
  assert.match(summarizeEvidence(evidence).headline, /Syntax OK · Not run: Kiritan's sandbox isn't available/);
  assert.equal(provedWorking(evidence), false);
  assert.match((await runSnippet('console.log("x");\n')).reason, /sandbox isn't available/);
  const tests = await runNodeTests({ "a.test.js": 'require("node:test")("t", () => {});' }, "a.test.js");
  assert.deepEqual([tests.ran, tests.notRun], [false, true]);
});

test("a lesson file that tries to write outside its folder is BLOCKED, named, and never counts as working", async () => {
  const outside = path.join(root, "escaped.txt");
  const file = write("lessons/01-hello/escape.js", `require("fs").writeFileSync(${JSON.stringify(outside)}, "x");\nconsole.log("done");\n`);
  const evidence = await verifyFile(file, { root, sandbox });
  assert.deepEqual(evidence.run.denials, ["it tried to write outside its sandbox"]);
  assert.deepEqual(summarizeEvidence(evidence), { status: "blocked", headline: "Blocked by the sandbox: it tried to write outside its sandbox" });
  assert.match(describeEvidence(evidence, file), /The sandbox BLOCKED something while it ran: it tried to write outside its sandbox/);
  assert.equal(provedWorking(evidence), false);
  assert.equal(fs.existsSync(outside), false);
});

test("a sandbox whose self-test FAILED runs nothing either (fail closed, with the reason)", async () => {
  class OldNode extends Sandbox { permissionArgs() { return []; } }
  const broken = new OldNode({ root: path.join(root, ".sandbox-broken") });
  const file = write("lessons/01-hello/blocked.js", 'console.log("must not run");\n');
  const evidence = await verifyFile(file, { root, sandbox: broken });
  assert.equal(evidence.run, null);
  assert.match(evidence.note, /The sandbox is unavailable, so nothing was run: the self-test found: reading a file outside the sandbox → allowed/);
});

test("working lesson code is proven to work", async () => {
  const file = write("lessons/01-hello/ok.js", 'console.log("Hello, CODE_HERO!");\n');
  const evidence = await verifyFile(file, { root, sandbox });
  assert.equal(provedWorking(evidence), true);
  assert.equal(evidence.run.output, "Hello, CODE_HERO!");
});

test("a syntax error is reported and the file is not run", async () => {
  const file = write("lessons/01-hello/broken.js", "function greet(name {\n  return name;\n}\n");
  const evidence = await verifyFile(file, { root, sandbox });
  assert.equal(evidence.syntax.ok, false);
  assert.equal(evidence.run, null);
  assert.match(evidence.syntax.error, /SyntaxError/);
});

test("an infinite loop is stopped by the time limit", async () => {
  const file = write("lessons/01-hello/loop.js", "while (true) {}\n");
  const started = Date.now();
  const evidence = await verifyFile(file, { root, timeoutMs: 1500, sandbox });
  assert.equal(evidence.run.timedOut, true);
  assert.ok(Date.now() - started < 5000);
  assert.equal(summarizeEvidence(evidence).status, "timeout");
});

test("project files are syntax-checked but never run", async () => {
  const file = write("projects/app/server.js", 'console.log("would start a server");\n');
  const evidence = await verifyFile(file, { root, sandbox });
  assert.equal(evidence.syntax.ok, true);
  assert.equal(evidence.run, null);
  assert.equal(provedWorking(evidence), false);
});

test("other file types aren't checked (yet)", async () => {
  const file = write("lessons/x/page.html", "<p>hi</p>");
  const evidence = await verifyFile(file, { root, sandbox });
  assert.equal(evidence.checked, false);
});

test("unsaved editor content is checked in a temporary copy, and the saved file is never touched", async () => {
  const file = write("lessons/01-hello/draft.js", 'console.log("saved version");\n');
  const evidence = await verifyFile(file, { root, sandbox, content: 'const a = "x";\nprint(a);\n' });
  assert.equal(evidence.unsaved, true);
  assert.equal(evidence.run.error, "ReferenceError: print is not defined");
  assert.match(summarizeEvidence(evidence).headline, /unsaved changes/);
  assert.equal(fs.readFileSync(file, "utf8"), 'console.log("saved version");\n', "your file was not changed");
  const same = await verifyFile(file, { root, sandbox, content: 'console.log("saved version");\n' });
  assert.equal(same.unsaved, false, "identical content checks the real file");
});

test("regression (benchmark): runSnippet catches suggested code that still uses print()", async () => {
  const result = await runSnippet('const greeting = "Hello";\nprint(greeting);\n', { sandbox });
  assert.equal(result.ran, true);
  assert.equal(result.ok, false);
  assert.equal(result.error, "ReferenceError: print is not defined");
  const good = await runSnippet('console.log("Hello");\n', { sandbox });
  assert.equal(good.ok, true);
  assert.equal(good.output, "Hello");
});

test("runSnippet refuses to run code that could touch your computer", async () => {
  for (const code of [
    "const fs = require('fs');\nfs.rmSync('x');",
    "import fs from 'node:fs';",
    "process.exit(1);",
    "fetch('https://example.com');",
    "while (true) {}",
    "eval('1+1');",
  ]) {
    const result = await runSnippet(code, { sandbox });
    assert.equal(result.ran, false, code);
  }
});

test("isLessonFile only accepts files inside lessons/", () => {
  assert.equal(isLessonFile(path.join(root, "lessons", "a", "b.js"), root), true);
  assert.equal(isLessonFile(path.join(root, "projects", "b.js"), root), false);
  assert.equal(isLessonFile(path.join(root, "lessons-old", "b.js"), root), false);
});

test("syntaxCheckCode checks Kiritan's suggested code without running it", async () => {
  assert.equal((await syntaxCheckCode("const a = 1;\nconsole.log(a);\n")).ok, true);
  assert.equal((await syntaxCheckCode("function (\n")).ok, false);
});
