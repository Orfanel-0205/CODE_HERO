// End-to-end for Phase 4.6 in the real window (fake Groq, fake Ollama, the REAL bridge):
//   1. Live comments: VS Code-style context sent over the bridge → the Live feed names the code.
//   2. 🏗 Plan a project → plan card (file tree, endpoints, steps) → Start building → PLAN.md + Pair mode.
//   3. 🏗 Build this step → several files with teaching notes and packages → Accept → files on disk.
//   4. 📝 Commit coach → "not a repository yet", the commands to run, and a .gitignore proposal.
// It uses a throwaway project folder (projects/e2e-shop-api) and deletes it afterwards.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { launchApp, check, ROOT, MENTOR, bridgeStats, fileState, REAL_BRIDGE_FILE } from "./cdp.mjs";
import { startFakeOllama } from "../helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "../helpers/fake-groq.js";

const out = path.join(MENTOR, "bench", "results");
const project = path.join(ROOT, "projects", "e2e-shop-api");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-build-e2e-"));
const envFile = path.join(tmp, ".env");
fs.writeFileSync(envFile, `GROQ_API_KEY=${FAKE_KEY}\n`);
fs.rmSync(project, { recursive: true, force: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PLAN = `PROJECT: e2e-shop-api
SUMMARY: A small shopping API to manage products.
STACK: Node.js, Express, PostgreSQL (pg), dotenv
QUESTIONS: none
FILE TREE:
\`\`\`text
e2e-shop-api/
  package.json
  src/
    server.js
    db.js
  db/
    migrations/
      001_create_products.sql
\`\`\`
DATABASE:
\`\`\`sql
CREATE TABLE products (id SERIAL PRIMARY KEY, name TEXT NOT NULL, price NUMERIC(10,2) NOT NULL CHECK (price >= 0));
\`\`\`
ENDPOINTS:
- GET /api/products: list products
- POST /api/products: add a product
STEPS:
1. Project setup (files: package.json, src/server.js): Express server with GET /health
2. Database (files: src/db.js, db/migrations/001_create_products.sql): pool and products table
3. Products routes (files: src/server.js): list and add products
SAY: Here's your plan.`;

const STEP1 = `PLAN: An Express server with a health check.
FILE: package.json
\`\`\`json
{ "name": "e2e-shop-api", "scripts": { "start": "node src/server.js" } }
\`\`\`
NOTES:
- scripts.start: the command that npm start runs
FILE: src/server.js
\`\`\`js
const express = require("express");
const app = express();
app.use(express.json());
app.get("/health", (req, res) => res.json({ ok: true }));
app.listen(3000, () => console.log("Listening on 3000"));
\`\`\`
NOTES:
- express(): creates the Express app (your web server)
- app.use(express.json()): middleware that reads JSON request bodies
- app.get: a route handler for GET /health
PACKAGES: express
RUN: npm start, then open http://localhost:3000/health
SAY: Your server can start now.`;

const ollama = await startFakeOllama();
const groq = await startFakeGroq();
// M1 Step 3: plans, build steps, reviews and commit messages are private, so the LOCAL model (fake Ollama) answers.
// Groq is still set up (with a key) to prove it gets nothing (checked at the end).
ollama.respond = (body) => {
  const prompt = body.messages.at(-1).content;
  if (/PROJECT: a short-kebab-case-name/.test(prompt)) return PLAN;
  if (/Now write ONLY step/.test(prompt)) return STEP1;
  if (/MESSAGE: the commit message/.test(prompt)) return "MESSAGE: feat: add express server\nWHY: Imperative and specific.\nSAY: ok";
  return "GOOD: ok.\nFIX: Nothing.\nHINT: Keep going.\nTEST IT: Try it.\nSAY: Looks good.";
};
// Two launches: (1) WITH the bridge, to send VS Code-style context for live comments. It uses the TEST's own bridge
// file (bridge isolation, 2026-11-29), so your normal VS Code can't find or join it; (2) WITHOUT it, so Accept writes
// the files directly (with a connected VS Code, Kiritan would hand the edit to VS Code instead).
const realBridgeBefore = fileState(REAL_BRIDGE_FILE);
let app = await launchApp({ env: { MENTOR_OLLAMA_URL: ollama.url, MENTOR_GROQ_URL: groq.url, MENTOR_ENV_FILE: envFile }, port: 9250 });
let evaluate = app.evaluate;
let waitFor = app.waitFor;
const text = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ""`);
const click = (sel) => evaluate(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) throw new Error("missing ${sel}"); b.click(); return true; })()`);
let failed = false;

// Talks to the bridge exactly like the VS Code extension does, through the TEST's own bridge file.
async function sendContext(file, content) {
  const info = JSON.parse(fs.readFileSync(app.bridgeFile, "utf8"));
  const res = await fetch(`http://127.0.0.1:${info.port}/context`, {
    method: "POST",
    headers: { Authorization: `Bearer ${info.token}`, "Content-Type": "application/json", "User-Agent": "kiritan-vscode/e2e" },
    body: JSON.stringify({ file, language: "javascript", dirty: true, content, cursor: { line: 1, character: 1 }, selection: null, diagnostics: [], workspaceFolders: [ROOT], editor: "e2e" }),
  });
  if (!res.ok) throw new Error(`bridge answered ${res.status}`);
}

try {
  console.log("Build e2e (Phase 4.6: live comments, planner, build steps, Commit coach; fake Groq)");
  await waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 30000);
  await evaluate(`(() => { document.body.classList.remove("collapsed"); try { localStorage.setItem("collapsed", "0"); } catch {} return true; })()`);
  await evaluate(`document.getElementById("code-row").classList.contains("hidden") && document.getElementById("btn-code").click()`);

  // ---- 1. Live comments ----
  const liveFile = path.join(ROOT, "projects", "e2e-shop-api", "src", "live.js");
  const v1 = 'const express = require("express");\nconst app = express();\napp.get("/api/products", async (req, res) => {\n  res.json([]);\n});\n';
  await sendContext(liveFile, v1);
  await waitFor("live summary", `/In this file: .*route handler/.test(document.getElementById("live-feed").textContent)`, 8000);
  check(true, `first look gives a summary: "${(await text("#live-feed .live-summary")).slice(0, 90)}"`);
  await sendContext(liveFile, `${v1}app.post("/api/products", async (req, res) => {\n  const { name } = req.body;\n  await pool.query("INSERT INTO products (name) VALUES ('" + name + "')");\n  res.status(201).json({ name });\n});\n`);
  await waitFor("live new route", `/POST \\/api\\/products/.test(document.getElementById("live-feed").textContent)`, 8000);
  const feed = await text("#live-feed");
  check(/object destructuring \{ name \}/.test(feed) || /request body/.test(feed), "new code is named in technical terms (destructuring / request body)");
  check(await evaluate(`[...document.querySelectorAll("#live-feed .live-item.warn")].some((b) => /SQL injection/.test(b.textContent))`), "SQL glued from strings is flagged as an SQL injection risk");
  check(/HTTP method and path/.test(await evaluate(`document.querySelector("#live-feed .live-item").title`)), "each name has a plain-English meaning on hover");
  await app.screenshot(path.join(out, "e2e-build-live.png"));
  // Bridge isolation: the test's own bridge file, and exactly the test's own messages arrived, counted at the bridge's
  // first line (before any check), so a rejected request from anyone else would show up too.
  check(Boolean(app.bridgeFile) && app.bridgeFile.startsWith(app.logDir) && fileState(REAL_BRIDGE_FILE) === realBridgeBefore, "the bridge used the test's own file (your real ~/.code-hero/bridge.json was never created)");
  const stats = await bridgeStats(app.bridgeFile);
  check(stats.received === 2 && stats.byRoute["/context"] === 2 && stats.byStatus["200"] === 2 && Object.keys(stats.byStatus).length === 1, `the bridge received exactly the test's 2 /context messages and nothing else (${stats.received} requests: ${JSON.stringify(stats.byRoute)}; answers ${JSON.stringify(stats.byStatus)}), so no other sender, like your normal VS Code, reached it`);
  check(stats.contexts.length === 2 && stats.contexts.every((c) => c.file === liveFile && c.workspaceFolders.length === 1 && c.workspaceFolders[0] === ROOT), "both contexts are the test's own file and workspace");
  await app.quit();

  // ---- 2. Plan a project (second launch, no bridge) ----
  // CODE_HERO itself is a Git repository since M0 Step 1, and projects/ is inside it. Git must stop looking
  // upward at projects/, so the test project really is "a fresh project with no repository yet"
  // (without this, the Commit coach correctly found CODE_HERO's repo and the uncommitted work in it).
  app = await launchApp({ env: { MENTOR_OLLAMA_URL: ollama.url, MENTOR_GROQ_URL: groq.url, MENTOR_ENV_FILE: envFile, MENTOR_NO_BRIDGE: "1", GIT_CEILING_DIRECTORIES: path.join(ROOT, "projects") }, port: 9251 });
  evaluate = app.evaluate;
  waitFor = app.waitFor;
  await waitFor("ready again", `/Ready!/.test(document.getElementById("status").textContent)`, 30000);
  await evaluate(`document.getElementById("code-row").classList.contains("hidden") && document.getElementById("btn-code").click()`);
  await evaluate(`(() => { document.getElementById("ask-input").value = "a small shopping API with products, using PostgreSQL"; return true; })()`);
  await click("#btn-plan");
  await waitFor("plan card", `!document.getElementById("plan-panel").classList.contains("hidden") && /e2e-shop-api/.test(document.getElementById("plan-panel").textContent)`, 15000);
  const planText = await text("#plan-panel");
  check(/src\/\s+server\.js/.test(await text("#plan-panel pre.tree")) || /server\.js/.test(planText), "the plan shows the file tree");
  check(/GET \/api\/products/.test(planText) && /POST \/api\/products/.test(planText), "the plan lists the API endpoints");
  check(/Products routes/.test(planText), "the plan lists the steps");
  check(/not checked yet: set up the test database/.test(planText), "without the test database, the schema is honestly marked 'not checked'");
  check(!fs.existsSync(project), "nothing is written while you're only looking at the plan");
  await app.screenshot(path.join(out, "e2e-build-plan.png"));

  await click("#btn-plan-start");
  await waitFor("PLAN.md proposal", `/PLAN\\.md/.test(document.getElementById("proposal-panel").textContent)`, 8000);
  await waitFor("pair mode", `ui.teaching?.mode === "pair" && ui.teaching.pair?.projectPlan`, 5000);
  check((await evaluate("ui.teaching.pair.steps.length")) === 3, "Pair mode opened with the plan's 3 steps");
  await click("#btn-accept");
  await waitFor("PLAN.md written", `/applied/.test(document.querySelector("#proposal-panel .p-status").textContent)`, 5000);
  check(fs.readFileSync(path.join(project, "PLAN.md"), "utf8").startsWith("# e2e-shop-api"), "Accept saved PLAN.md in projects/e2e-shop-api");

  // ---- 3. Build step 1 ----
  await sleep(500);
  await click("#btn-build-step");
  await waitFor("build proposal", `/server\\.js/.test(document.getElementById("proposal-panel").textContent) && /waiting for you/.test(document.getElementById("proposal-panel").textContent)`, 15000);
  const build = await text("#proposal-panel");
  check(/package\.json/.test(build) && /server\.js/.test(build), "the step writes several files (package.json, src/server.js)");
  check(await evaluate(`document.querySelectorAll("#proposal-panel .p-notes li").length >= 3`), "teaching notes explain each file in technical terms");
  check(/npm install express/.test(build), "it says which packages to install (you run npm install)");
  check(/Try it:/.test(build), "it says how to try the step");
  check(/Syntax checked/.test(build), "the code was checked before you saw it");
  await app.screenshot(path.join(out, "e2e-build-step.png"));
  await click("#btn-accept");
  await waitFor("step applied", `/applied/.test(document.querySelector("#proposal-panel .p-status").textContent)`, 5000);
  check(fs.existsSync(path.join(project, "src", "server.js")) && fs.existsSync(path.join(project, "package.json")), "Accept created the files in their folders");

  // ---- 4. Commit coach ----
  await sleep(800);
  await click("#btn-git");
  await waitFor("git panel", `!document.getElementById("git-panel").classList.contains("hidden") && /Commit coach/.test(document.getElementById("git-panel").textContent)`, 10000);
  const gitText = await text("#git-panel");
  check(/isn't a Git repository yet/.test(gitText) && /git init/.test(gitText), "Commit coach explains Git and shows 'git init' for you to run");
  check(!fs.existsSync(path.join(project, ".git")), "Kiritan never runs git init (or any write command) herself");
  await waitFor(".gitignore proposal", `/\\.gitignore/.test(document.getElementById("proposal-panel").textContent)`, 5000);
  check(true, "a .gitignore (node_modules, .env) is proposed for you to accept");
  await app.screenshot(path.join(out, "e2e-build-git.png"));

  check(groq.requests.filter((r) => r.path.endsWith("/chat/completions")).length === 0, "M1 Step 3: Groq received nothing (plans, build steps and commit messages stayed on this laptop)");
  check(app.pageErrors.length === 0, `no errors in the window${app.pageErrors.length ? `: ${app.pageErrors.join(" | ")}` : ""}`);
} catch (err) {
  failed = true;
  console.error(`\n${err.message}`);
  await app.screenshot(path.join(out, "e2e-build-failure.png")).catch(() => {});
  console.error(`  status: ${await text("#status").catch(() => "?")}`);
} finally {
  await app.quit();
  await groq.close();
  await ollama.close();
  for (const dir of [project, tmp]) fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failed ? "\nBuild e2e FAILED" : "\nBuild e2e passed");
process.exit(failed ? 1 : 0);
