// verify.js must report REAL facts: the real error, real timeouts, and never run project files.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { verifyFile, summarizeEvidence, describeEvidence, provedWorking, syntaxCheckCode, runSnippet, isLessonFile } from "../verify.js";
import { HELLO_WITH_PRINT } from "./helpers/incident.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-verify-"));
const write = (rel, code) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, code);
  return file;
};
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test("regression: running the incident file reports the real 'ReferenceError: print is not defined'", async () => {
  const file = write("lessons/01-hello/hello.js", HELLO_WITH_PRINT);
  const evidence = await verifyFile(file, { root });
  assert.equal(evidence.syntax.ok, true, "the syntax is fine, it's a runtime error");
  assert.equal(evidence.run.ok, false);
  assert.equal(evidence.run.error, "ReferenceError: print is not defined");
  assert.equal(provedWorking(evidence), false);
  assert.deepEqual(summarizeEvidence(evidence), { status: "error", headline: "ReferenceError: print is not defined" });
  assert.match(describeEvidence(evidence, file), /Real output:[\s\S]*ReferenceError: print is not defined/);
  assert.doesNotMatch(evidence.run.output, new RegExp(root.replace(/\\/g, "\\\\")), "long folder paths are trimmed");
});

test("working lesson code is proven to work", async () => {
  const file = write("lessons/01-hello/ok.js", 'console.log("Hello, CODE_HERO!");\n');
  const evidence = await verifyFile(file, { root });
  assert.equal(provedWorking(evidence), true);
  assert.equal(evidence.run.output, "Hello, CODE_HERO!");
});

test("a syntax error is reported and the file is not run", async () => {
  const file = write("lessons/01-hello/broken.js", "function greet(name {\n  return name;\n}\n");
  const evidence = await verifyFile(file, { root });
  assert.equal(evidence.syntax.ok, false);
  assert.equal(evidence.run, null);
  assert.match(evidence.syntax.error, /SyntaxError/);
});

test("an infinite loop is stopped by the time limit", async () => {
  const file = write("lessons/01-hello/loop.js", "while (true) {}\n");
  const started = Date.now();
  const evidence = await verifyFile(file, { root, timeoutMs: 1500 });
  assert.equal(evidence.run.timedOut, true);
  assert.ok(Date.now() - started < 5000);
  assert.equal(summarizeEvidence(evidence).status, "timeout");
});

test("project files are syntax-checked but never run", async () => {
  const file = write("projects/app/server.js", 'console.log("would start a server");\n');
  const evidence = await verifyFile(file, { root });
  assert.equal(evidence.syntax.ok, true);
  assert.equal(evidence.run, null);
  assert.equal(provedWorking(evidence), false);
});

test("other file types aren't checked (yet)", async () => {
  const file = write("lessons/x/page.html", "<p>hi</p>");
  const evidence = await verifyFile(file, { root });
  assert.equal(evidence.checked, false);
});

test("unsaved editor content is checked in a temporary copy, and the saved file is never touched", async () => {
  const file = write("lessons/01-hello/draft.js", 'console.log("saved version");\n');
  const evidence = await verifyFile(file, { root, content: 'const a = "x";\nprint(a);\n' });
  assert.equal(evidence.unsaved, true);
  assert.equal(evidence.run.error, "ReferenceError: print is not defined");
  assert.match(summarizeEvidence(evidence).headline, /unsaved changes/);
  assert.equal(fs.readFileSync(file, "utf8"), 'console.log("saved version");\n', "your file was not changed");
  const same = await verifyFile(file, { root, content: 'console.log("saved version");\n' });
  assert.equal(same.unsaved, false, "identical content checks the real file");
});

test("regression (benchmark): runSnippet catches suggested code that still uses print()", async () => {
  const result = await runSnippet('const greeting = "Hello";\nprint(greeting);\n');
  assert.equal(result.ran, true);
  assert.equal(result.ok, false);
  assert.equal(result.error, "ReferenceError: print is not defined");
  const good = await runSnippet('console.log("Hello");\n');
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
    const result = await runSnippet(code);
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
