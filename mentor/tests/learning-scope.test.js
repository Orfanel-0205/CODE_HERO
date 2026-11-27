// Regression (2026-11-13): Learning Mode hid the full code Groq wrote for the learner's OWN project
// (backend/server.js, outside CODE_HERO). The rule agreed in Phase 4.5: hints first in lessons/ only;
// projects/ and any folder open in VS Code get the full code.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { startFakeOllama } from "./helpers/fake-ollama.js";
import { makeMentor, waitFor } from "./helpers/mentor-setup.js";

const LONG_CODE = [
  "Here is the route:",
  "```js",
  "router.get('/products', (req, res) => {",
  "  res.json(products);",
  "});",
  "router.post('/products', (req, res) => {",
  "  const { name, price } = req.body;",
  "  if (!name) return res.status(400).json({ error: 'Invalid product' });",
  "  products.push({ id: products.length + 1, name, price });",
  "  res.status(201).json(products.at(-1));",
  "});",
  "```",
  "SAY: Two routes for products.",
].join("\n");

let fake;
test.before(async () => { fake = await startFakeOllama(); });
test.after(async () => { await fake.close(); });

async function askWithOpenFile(t, file, content) {
  const ctx = await makeMentor(t, fake);
  fake.respond = () => LONG_CODE;
  ctx.mentor.setEditorContext({ file, content, languageId: "javascript", cursor: { line: 1, character: 1 }, diagnostics: [] });
  ctx.mentor.ask("How do I add product routes?");
  await waitFor(() => ctx.done().length === 1, 5000, "answer");
  return ctx.done()[0];
}

test("your own project OUTSIDE CODE_HERO (open in VS Code): Learning Mode shows the full code", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "my-backend-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const job = await askWithOpenFile(t, path.join(dir, "backend", "server.js"), "const express = require('express');\n");
  assert.match(job.answer, /router\.post\('\/products'/, "the code is shown");
  assert.doesNotMatch(job.answer, /Code hidden in Learning Mode/);
});

test("projects/ inside CODE_HERO: Learning Mode shows the full code", async (t) => {
  const ctx = await makeMentor(t, fake);
  const file = ctx.write("projects/shop/server.js", "const express = require('express');\n");
  fake.respond = () => LONG_CODE;
  ctx.mentor.setEditorContext({ file, content: "const express = require('express');\n", languageId: "javascript", cursor: { line: 1, character: 1 }, diagnostics: [] });
  ctx.mentor.ask("How do I add product routes?");
  await waitFor(() => ctx.done().length === 1, 5000, "answer");
  assert.match(ctx.done()[0].answer, /router\.post/);
});

test("lessons/: Learning Mode still hides long solution code (hints first)", async (t) => {
  const ctx = await makeMentor(t, fake);
  const file = ctx.write("lessons/x/a.js", "console.log(1);\n");
  fake.respond = () => LONG_CODE;
  ctx.mentor.setEditorContext({ file, content: "console.log(1);\n", languageId: "javascript", cursor: { line: 1, character: 1 }, diagnostics: [] });
  ctx.mentor.ask("How do I add product routes?");
  await waitFor(() => ctx.done().length === 1, 5000, "answer");
  assert.match(ctx.done()[0].answer, /Code hidden in Learning Mode/);
  assert.doesNotMatch(ctx.done()[0].answer, /router\.post/);
});
