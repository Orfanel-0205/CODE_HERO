// Phase 4.6: live comments. Plain code names what you wrote, in technical terms, with no AI.

import test from "node:test";
import assert from "node:assert/strict";

import { detectConstructs, summarize, TERMS, LiveCommentator } from "../live.js";

const SHOP = `const express = require("express");
const { Pool } = require("pg");
const app = express();
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
app.use(express.json());

app.get("/api/products", async (req, res) => {
  const result = await pool.query("SELECT * FROM products WHERE price < $1", [req.query.max]);
  res.json(result.rows);
});

app.post("/api/products", async (req, res) => {
  const { name, price } = req.body;
  if (!name || typeof price !== "number") {
    return res.status(400).json({ error: "Invalid product" });
  }
  try {
    const result = await pool.query(\`INSERT INTO products (name, price) VALUES ('\${name}', \${price}) RETURNING *\`);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(3000, () => console.log("Listening"));
module.exports = app;
`;

const labels = (code) => detectConstructs(code).map((i) => i.label);

test("an Express + PostgreSQL API: routes, middleware, pool, request parts, status codes and SQL are named", () => {
  const found = labels(SHOP);
  for (const expected of [
    'require("express")', 'require("pg")', "object destructuring { Pool }", "Express app (express())",
    "PostgreSQL connection pool (new Pool)", "environment variable DATABASE_URL", "middleware: express.json()",
    "Express route handler (async): GET /api/products", "Express route handler (async): POST /api/products",
    "parameterized SQL query (SELECT with $1...)", "query string (req.query)", "request body (req.body)",
    "object destructuring { name, price }", "HTTP status 400 Bad Request", "HTTP status 201 Created", "HTTP status 500 Internal Server Error",
    "try/catch", "server starts listening (port 3000)", "module.exports = app",
  ]) {
    assert.ok(found.includes(expected), `missing "${expected}" in:\n${found.join("\n")}`);
  }
  assert.ok(found.some((l) => l.startsWith("await pool.query")), "await is named");
  assert.ok(found.some((l) => /^JSON response res\.json/.test(l)), "res.json is a JSON response");
  assert.ok(found.includes('JSON response res.json({ error: "Invalid product)'), `chained res.status(400).json(...) counts too:\n${found.join("\n")}`);
});

test("security: SQL glued together from strings is flagged as SQL injection (and parameterized SQL isn't)", () => {
  const items = detectConstructs(SHOP);
  const warnings = items.filter((i) => i.level === "warn");
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].id, "sql-injection");
  assert.equal(warnings[0].line, 18, "points at the INSERT built with ${name}");
  assert.equal(detectConstructs('db.query("SELECT * FROM t WHERE id = " + id);')[0].id, "sql-injection", "+ concatenation too");
});

test("lesson-style code: functions, default parameters, loops, conditions, array methods, template literals", () => {
  const code = `function greet(name = "stranger") {
  return \`Hello, \${name}!\`;
}
const double = (n) => n * 2;
let total = 0;
for (const score of scores) { total += score; }
for (let i = 0; i < 3; i++) {}
const big = scores.filter((s) => s > 50);
const label = total > 100 ? "high" : "low";
while (total > 0) total--;
class Shop extends Store {}
`;
  const found = labels(code);
  for (const expected of ['function declaration greet(name = "stranger")', 'default parameter name = "stranger"', "arrow function double",
    "variable total", "for...of over scores", "array method .filter()", "class Shop", "class Shop extends Store"]) {
    assert.ok(found.includes(expected), `missing "${expected}" in:\n${found.join("\n")}`);
  }
  assert.ok(found.some((l) => l.startsWith("template literal `Hello")));
  assert.ok(found.some((l) => l.startsWith("for loop")));
  assert.ok(found.some((l) => l.startsWith("ternary")));
  assert.ok(found.some((l) => l.startsWith("while (")));
});

test("every name has a plain-English meaning", () => {
  for (const item of [...detectConstructs(SHOP), ...detectConstructs("function a(...r) { setTimeout(() => {}, 1); new Promise(() => {}).then(() => {}); JSON.parse('1'); }")]) {
    assert.ok(TERMS[item.id]?.plain?.length > 20, `no meaning for ${item.id}`);
  }
});

test("half-typed code is skipped, not commented on", () => {
  assert.equal(detectConstructs("function add(a, b) {\n  return a +"), null);
});

test("first look = one summary; after that only NEW things are announced, and editing other lines doesn't repeat them", () => {
  const events = [];
  const fakeMentor = { on() {}, label: (f) => f, activeEditor: () => null };
  const live = new LiveCommentator(fakeMentor);
  const first = live.update("shop.js", SHOP);
  assert.match(first.summary, /^In this file: .*Express route handlers/);
  assert.match(first.summary, /⚠ 1 thing to fix/);
  assert.equal(first.items.length, 1, "only the warning is listed on first look");
  events.push(first);

  assert.equal(live.update("shop.js", `// a comment at the top\n${SHOP}`), null, "lines moved but nothing new: silence");
  const added = live.update("shop.js", SHOP.replace("app.listen", 'app.delete("/api/products/:id", async (req, res) => {\n  res.status(204).json({});\n});\napp.listen'));
  assert.deepEqual(added.items.map((i) => i.label), ["Express route handler (async): DELETE /api/products/:id", "JSON response res.json({})", "HTTP status 204 No Content"]);
  assert.equal(added.items[0].term, "Express route handler");
  assert.match(added.items[0].plain, /HTTP method and path/);
});

test("a big paste is summarized: at most 4 comments, warnings first", () => {
  const fakeMentor = { on() {}, label: (f) => f, activeEditor: () => null };
  const live = new LiveCommentator(fakeMentor);
  live.update("a.js", "const x = 1;\n");
  const event = live.update("a.js", `const x = 1;\n${SHOP}`);
  assert.equal(event.items.length, 4);
  assert.match(event.summary, /You added \d+ things/);
  assert.ok(event.items.some((i) => i.level === "warn"), "the SQL injection warning always makes the cut");
});

test("summary helper reads naturally", () => {
  assert.equal(summarize([]), "");
  assert.match(summarize(detectConstructs("function a() {}\nfunction b() {}\n")), /^In this file: 2 function declarations\.$/);
});
