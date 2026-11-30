// Phase 4.6: the project planner and build steps (fake Groq, fake Ollama, a fake SQL checker).
// M1 Step 3: plans and build steps are private (your idea, your project's file list), so the LOCAL model (the fake
// Ollama) answers them, and every test checks at the end that Groq received no chat request.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig } from "../core.js";
import { Teacher } from "../teaching.js";
import { CoWorker } from "../cowork.js";
import { Planner, planMarkdown } from "../planner.js";
import { parseProjectPlan, planProblems, projectPlanMessages } from "../prompts.js";
import { startFakeOllama } from "./helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "./helpers/fake-groq.js";
import { waitFor } from "./helpers/mentor-setup.js";

const PLAN_ANSWER = `PROJECT: shop-api
SUMMARY: A small shopping API for a store owner to manage products and orders.
STACK: Node.js, Express, PostgreSQL (pg), dotenv
QUESTIONS: none
FILE TREE:
\`\`\`text
shop-api/
  package.json
  .env.example
  src/
    server.js
    db.js
    routes/
      products.js
  db/
    migrations/
      001_create_products.sql
\`\`\`
DATABASE:
\`\`\`sql
CREATE TABLE products (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  price NUMERIC(10,2) NOT NULL CHECK (price >= 0)
);
\`\`\`
ENDPOINTS:
- GET /api/products: list all products
- POST /api/products: add a product
STEPS:
1. Project setup (files: package.json, src/server.js): Express server with GET /health
2. Database connection and products table (files: src/db.js, db/migrations/001_create_products.sql): connect with a pool
3. Products routes (files: src/routes/products.js): list and add products with validation
SAY: Here's the plan for your shop API.`;

const STEP_2_ANSWER = `PLAN: Adds the database connection pool and the products table.
FILE: src/db.js
\`\`\`js
const { Pool } = require("pg");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
module.exports = pool;
\`\`\`
NOTES:
- Pool: a set of reusable PostgreSQL connections
- process.env.DATABASE_URL: the database address comes from .env, never from code
FILE: db/migrations/002_add_stock.sql
\`\`\`sql
ALTER TABLE products ADD COLUMN stock INTEGER NOT NULL DEFAULT 0;
\`\`\`
NOTES:
- ALTER TABLE: changes an existing table
FILE: package.json
\`\`\`json
{ "name": "shop-api", "scripts": { "start": "node src/server.js" } }
\`\`\`
PACKAGES: pg dotenv
RUN: npm install pg dotenv, then npm start
SAY: Your app can talk to PostgreSQL now.`;

let ollama;
let groq;
const groqChats = () => groq.requests.filter((r) => r.path.endsWith("/chat/completions"));
const lastLocalPrompt = () => ollama.requests.filter((r) => r.path === "/api/chat").at(-1).body.messages.at(-1).content;
test.before(async () => {
  ollama = await startFakeOllama();
  groq = await startFakeGroq();
});
test.after(async () => {
  await ollama.close();
  await groq.close();
});

function fakeSql(log, result = { ok: true, connected: true }) {
  return { ping: async () => ({ ok: true, database: "kiritan_sandbox", user: "kiritan_checker", version: "PostgreSQL 18.1" }), check: async (files) => { log.push(files.map((f) => f.name)); return typeof result === "function" ? result(files) : result; } };
}

async function setup(t, { sql = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-planner-"));
  fs.writeFileSync(path.join(root, "PROGRESS.md"), "**Current phase:** 1 (JavaScript basics)\n");
  const envFile = path.join(root, ".env");
  fs.writeFileSync(envFile, `GROQ_API_KEY=${FAKE_KEY}\n`);
  groq.requests.length = 0;
  groq.fail = null;
  ollama.requests.length = 0;
  ollama.respond = (body) => (/Now write ONLY step/.test(body.messages.at(-1).content) ? STEP_2_ANSWER : PLAN_ANSWER);
  const config = loadConfig({ ollamaUrl: ollama.url, watchFolders: ["lessons", "projects"], cloud: { url: groq.url } }, { file: null });
  const mentor = new Mentor({ config, root, logDir: path.join(root, "logs"), envFile, deps: sql ? { sql } : {} });
  const teacher = new Teacher(mentor);
  const coworker = new CoWorker(mentor);
  const planner = new Planner(mentor);
  const events = [];
  const emit = mentor.emit.bind(mentor);
  mentor.emit = (type, data) => {
    events.push({ type, data });
    return emit(type, data);
  };
  await mentor.start({ watch: false, warmUp: false });
  t.after(async () => {
    await mentor.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
    assert.equal(groqChats().length, 0, "M1 Step 3: Groq never received a plan or a build step");
  });
  const last = (type) => events.filter((e) => e.type === type).at(-1)?.data;
  return { mentor, teacher, coworker, planner, events, root, last };
}

test("parser: a plan becomes name, file tree paths, SQL, endpoints and steps (with their files)", () => {
  const plan = parseProjectPlan(PLAN_ANSWER);
  assert.equal(plan.name, "shop-api");
  assert.deepEqual(plan.paths, ["package.json", ".env.example", "src/server.js", "src/db.js", "src/routes/products.js", "db/migrations/001_create_products.sql"]);
  assert.match(plan.sql, /^CREATE TABLE products/);
  assert.deepEqual(plan.endpoints.map((e) => `${e.method} ${e.path}`), ["GET /api/products", "POST /api/products"]);
  assert.equal(plan.steps.length, 3);
  assert.deepEqual(plan.steps[1].files, ["src/db.js", "db/migrations/001_create_products.sql"]);
  assert.equal(plan.steps[0].text, "Project setup: Express server with GET /health");
  assert.equal(plan.questions, "");
  assert.match(planMarkdown(plan), /## File tree[\s\S]*## Database \(PostgreSQL\)[\s\S]*- `POST \/api\/products`: add a product[\s\S]*3\. \[ \] Products routes/);
});

test("plan → checked (schema run in PostgreSQL) → Start building: PLAN.md proposal + Pair mode with the plan's steps", async (t) => {
  const log = [];
  const { planner, teacher, coworker, root, last } = await setup(t, { sql: fakeSql(log) });
  assert.equal(planner.plan("a shopping API with products").ok, true);
  await waitFor(() => last("project-plan"), 5000, "plan");
  const view = last("project-plan");
  assert.equal(view.name, "shop-api");
  assert.equal(view.root, "projects/shop-api", "a new project goes in CODE_HERO/projects");
  assert.match(view.checks[0].label, /schema ran in PostgreSQL \(then it was undone\)/);
  assert.deepEqual(log[0], ["database schema"]);
  assert.ok(!fs.existsSync(path.join(root, "projects", "shop-api")), "nothing is written while you're only looking at the plan");

  assert.equal((await planner.handle("start")).ok, true);
  const proposal = [...coworker.proposals.values()].at(-1);
  assert.equal(proposal.files[0].label, "projects/shop-api/PLAN.md");
  assert.equal(teacher.state.mode, "pair");
  assert.equal(teacher.state.pair.steps.length, 3);
  assert.equal(teacher.state.pair.root, path.join(root, "projects", "shop-api"));
  coworker.handle("accept", { id: proposal.id });
  assert.match(fs.readFileSync(path.join(root, "projects", "shop-api", "PLAN.md"), "utf8"), /^# shop-api/);
});

test("🏗 Build this step: several files in folders, teaching notes, packages, and migrations run AFTER the earlier ones", async (t) => {
  const log = [];
  const { planner, teacher, coworker, root, last } = await setup(t, { sql: fakeSql(log) });
  planner.plan("a shopping API with products");
  await waitFor(() => last("project-plan"), 5000, "plan");
  await planner.handle("start");
  const project = path.join(root, "projects", "shop-api");
  fs.mkdirSync(path.join(project, "db", "migrations"), { recursive: true });
  fs.writeFileSync(path.join(project, "db", "migrations", "001_create_products.sql"), "CREATE TABLE products (id SERIAL PRIMARY KEY);\n");
  teacher.state.pair.current = 1;
  teacher.handle("writeStep");
  await waitFor(() => last("proposal")?.kind === "build", 5000, "build proposal");
  const p = last("proposal");
  assert.deepEqual(p.files.map((f) => f.label), ["projects/shop-api/src/db.js", "projects/shop-api/db/migrations/002_add_stock.sql", "projects/shop-api/package.json"]);
  assert.ok(p.files.every((f) => f.isNew));
  assert.deepEqual(p.files[0].notes, ["Pool: a set of reusable PostgreSQL connections", "process.env.DATABASE_URL: the database address comes from .env, never from code"]);
  assert.deepEqual(p.packages, ["pg", "dotenv"]);
  assert.match(p.run, /npm install pg dotenv/);
  assert.deepEqual(log.at(-1), ["projects/shop-api/db/migrations/001_create_products.sql", "projects/shop-api/db/migrations/002_add_stock.sql"], "001 runs before the new 002");
  assert.ok(p.checks.some((c) => /after 1 earlier migration: it works/.test(c.label)), JSON.stringify(p.checks));
  assert.ok(p.checks.some((c) => /Syntax checked/.test(c.label)));
  const prompt = lastLocalPrompt();
  assert.match(prompt, /Now write ONLY step 2: Database connection and products table/);
  assert.match(prompt, /db\/migrations\/001_create_products\.sql/, "the build prompt knows which files exist");

  coworker.handle("accept", { id: p.id });
  assert.ok(fs.existsSync(path.join(project, "src", "db.js")));
  assert.ok(fs.existsSync(path.join(project, "db", "migrations", "002_add_stock.sql")));
});

test("a schema with a SQL error is flagged on the plan, with the line", async (t) => {
  const log = [];
  const { planner, last } = await setup(t, { sql: fakeSql(log, { ok: false, connected: true, failedFile: "database schema", line: 4, error: 'type "numbr" does not exist' }) });
  planner.plan("a shopping API with products");
  await waitFor(() => last("project-plan"), 5000, "plan");
  const view = last("project-plan");
  assert.equal(view.ok, false);
  assert.match(view.checks[0].label, /error on line 4: type "numbr" does not exist/);
});

test("without the test database, the plan says the schema wasn't checked (no fake ✓)", async (t) => {
  const { planner, last } = await setup(t);
  planner.plan("a shopping API with products");
  await waitFor(() => last("project-plan"), 5000, "plan");
  assert.match(last("project-plan").checks[0].label, /not checked yet: set up the test database/);
});

test("your own project open in VS Code (outside CODE_HERO): the plan is made INSIDE it, but the AI gets ONLY the goal (M2 Step 3; its files need the Step 4 checkbox)", async (t) => {
  const { planner, mentor, last } = await setup(t);
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "my-shop-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const file = path.join(workspace, "backend", "server.js");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "const express = require('express');\n");
  mentor.editorConnected = true;
  mentor.setEditorContext({ file, content: "const express = require('express');\n", languageId: "javascript", workspaceFolders: [workspace], cursor: { line: 1, character: 1 }, diagnostics: [] });
  planner.plan("add products and orders to my shop");
  await waitFor(() => last("project-plan"), 5000, "plan");
  assert.equal(last("project-plan").existing, true);
  assert.equal(planner.current.root, path.resolve(workspace));
  assert.doesNotMatch(lastLocalPrompt(), /already exists|Its files|server\.js|express|my-shop-/, "no file tree, file name, content or folder name reaches the AI");
  assert.match(lastLocalPrompt(), /add products and orders to my shop/, "(control: the goal does)");
  assert.deepEqual(mentor.lastContext.included, [], "the plan recipe attached nothing");
});

test("a too-short idea is refused with an example", async (t) => {
  const { planner } = await setup(t);
  const result = planner.plan("api");
  assert.equal(result.ok, false);
  assert.match(result.error, /like: a shopping API/);
});

// M1 Step 4 (decision A): the REAL weak plan gemma3:4b wrote in the Step 3 measurement (copied as it came).
const WEAK_LOCAL_PLAN = `PROJECT: shopping-api
SUMMARY: This API will allow users to browse products and place orders. It will be a simple backend for a small e-commerce application.
STACK: nodejs, express, postgresql, dotenv
QUESTIONS: none
FILE TREE:
\`\`\`text
shopping-api/
  folders/
    api/
      index.js
      products.js
      orders.js
    db/
      migrations/
        01_create_products_table.js
        02_create_orders_table.js
\`\`\`
DATABASE:
\`\`\`sql
-- no database
\`\`\`
ENDPOINTS:
- GET /products: Returns a list of all products.
- POST /orders: Creates a new order.
STEPS:
1.  **Set up the project structure** (api/index.js, db/migrations): This step creates the basic folder structure for our project.
SAY: Let's start by setting up the basic folder structure for our shopping API.`;

test("plan checks (decision A): the local model's weak plan gets clear warnings, found by code", () => {
  const labels = planProblems(parseProjectPlan(WEAK_LOCAL_PLAN), "a shopping API with products and orders").map((p) => p.label);
  assert.deepEqual(labels, [
    "⚠ The plan has only 1 step; a good plan has 4 to 8. Press 🏗 Plan again, or add steps yourself.",
    "⚠ The stack says PostgreSQL, but the plan has no CREATE TABLE. Press 🏗 Plan again (or write the schema in the database step).",
    "⚠ Migrations should be plain .sql files, not 01_create_products_table.js, 02_create_orders_table.js.",
    "⚠ Step 1 doesn't say which files it creates (🏗 Build this step needs them).",
  ]);
});

test("the parser reads steps even when the model writes extra words in the header ('STEPS (4 numbered steps):')", () => {
  const plan = parseProjectPlan(PLAN_ANSWER.replace("STEPS:", "STEPS (4 numbered steps):"));
  assert.equal(plan.steps.length, 3, "found in the M1 Step 4 measurement: the old parser found 0 steps here");
  assert.equal(plan.endpoints.length, 2, "and the endpoints still end where the steps begin");
});

test("plan checks: a good plan gets no warnings; a missing endpoint list or file tree is named", () => {
  const good = parseProjectPlan(PLAN_ANSWER.replace("SAY:", "4. Orders table (files: db/migrations/002_create_orders.sql): orders with a foreign key\nSAY:"));
  assert.deepEqual(planProblems(good, "a shopping API"), []);
  assert.match(planProblems(parseProjectPlan(PLAN_ANSWER), "a shopping API")[0].label, /only 3 steps/, "the planner tests' 3-step plan: one warning");
  const noEndpoints = { ...good, endpoints: [], paths: [] };
  const labels = planProblems(noEndpoints, "a REST API for notes").map((p) => p.label);
  assert.equal(labels.length, 2);
  assert.ok(labels[0].startsWith("⚠ You asked for an API, but the plan lists no endpoints"), labels[0]);
  assert.ok(labels[1].startsWith("⚠ The file tree is missing"), labels[1]);
  assert.equal(planProblems({ ...good, stack: "Node.js, SQLite" }, "a notes app").length, 0, "SQLite isn't PostgreSQL: no tables warning about PostgreSQL");
});

test("the plan prompt now spells out what gemma3:4b got wrong (4–8 steps, tables for PostgreSQL, .sql migrations, files per step)", () => {
  const text = projectPlanMessages({ goal: "a shop API", ctx: { level: "beginner", senior: false, characterName: "Kiritan", voiceLanguage: "english" } }).map((m) => m.content).join("\n");
  assert.match(text, /\nSTEPS:\n/, "the header stays exactly 'STEPS:' (a longer one was copied back with extra words)");
  assert.match(text, /\(4 to 8 numbered steps in total, one per line\)/);
  assert.doesNotMatch(text, /-- no database" if none/, "the template no longer offers '-- no database' (gemma copied it 3 times out of 3)");
  assert.match(text, /PostgreSQL, the DATABASE part MUST contain a CREATE TABLE statement for every table/);
  assert.doesNotMatch(text, /-- no database/, "no '-- no database' text anywhere to copy (gemma copied it from the rule itself too)");
  assert.match(text, /plain SQL files: db\/migrations\/001_create_products\.sql \(never \.js\)/);
  assert.match(text, /Every step names the files it creates or changes/);
});
