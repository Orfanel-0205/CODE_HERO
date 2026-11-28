// Phase 4.6: the Git coach. Real git repositories in temporary folders, a fake Groq.
// Kiritan only READS git; secrets are found by code, never shown, and removed before the AI sees anything.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig } from "../core.js";
import { Teacher } from "../teaching.js";
import { CoWorker } from "../cowork.js";
import { GitCoach, findSecrets, redactSecrets, git, parseStatus } from "../gitcoach.js";
import { startFakeOllama } from "./helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "./helpers/fake-groq.js";
import { waitFor } from "./helpers/mentor-setup.js";

// A fake leaked key, built at runtime so this file never contains key-shaped text (M0 test hygiene).
const LEAKED = ["gsk", "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456"].join("_");
const run = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, stdio: "pipe" }).toString();

let ollama;
let groq;
test.before(async () => {
  ollama = await startFakeOllama();
  groq = await startFakeGroq();
});
test.after(async () => {
  await ollama.close();
  await groq.close();
});

async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-git-"));
  fs.writeFileSync(path.join(root, "PROGRESS.md"), "**Current phase:** 1 (JavaScript basics)\n");
  const envFile = path.join(root, ".kiritan-env");
  fs.writeFileSync(envFile, `GROQ_API_KEY=${FAKE_KEY}\n`);
  groq.requests.length = 0;
  groq.fail = null;
  ollama.requests.length = 0;
  // M1 Step 3: a diff is private code, so the LOCAL model (the fake Ollama) writes the commit message.
  ollama.respond = () => "MESSAGE: feat(products): add list route\nWHY: It says what changed, in the imperative mood.\nSAY: Here's a commit message.";
  const config = loadConfig({ ollamaUrl: ollama.url, watchFolders: ["lessons", "projects"], cloud: { url: groq.url } }, { file: null });
  const mentor = new Mentor({ config, root, logDir: path.join(root, "logs"), envFile });
  new Teacher(mentor);
  const coworker = new CoWorker(mentor);
  const coach = new GitCoach(mentor);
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
  });
  const project = path.join(root, "projects", "shop");
  fs.mkdirSync(path.join(project, "src"), { recursive: true });
  fs.writeFileSync(path.join(project, "package.json"), '{ "name": "shop" }\n');
  fs.writeFileSync(path.join(project, "src", "server.js"), "const express = require('express');\n");
  mentor.state.lastFile = path.join(project, "src", "server.js");
  const last = (type) => events.filter((e) => e.type === type).at(-1)?.data;
  return { mentor, coworker, coach, project, events, last };
}

test("secrets are found by code (file + line only), placeholders are ignored, and redaction hides the values", () => {
  // Built from pieces at runtime (M0 test hygiene: no credential-shaped literals in the repository).
  const url = ["postgres://shop", "Hunter22@localhost/shop"].join(":");
  const pw = ["password", ' = "letmein1"'].join("");
  const text = `const key = "${LEAKED}";\nconst url = "${url}";\nconst ${pw};\nGROQ_API_KEY=your-key-here\n`;
  // M0 Step 2: the coach uses privacy.js (the same rules as the commit scanner, logs and AI requests).
  assert.deepEqual(findSecrets(text).map((s) => `${s.line}:${s.name}`), ["1:a Groq API key", "2:a password in a connection URL", "3:a hard-coded secret"]);
  const hidden = redactSecrets(text);
  for (const secret of [LEAKED, "Hunter22", "letmein1"]) assert.ok(!hidden.includes(secret), `${secret} was hidden`);
  assert.match(hidden, /\[secret hidden: Groq API key\]/);
});

test("Kiritan only runs READ-ONLY git commands: add, commit and push are refused", async () => {
  for (const cmd of ["add", "commit", "push", "reset", "checkout"]) await assert.rejects(git([cmd, "."], os.tmpdir()), /only runs read-only git commands/);
  assert.equal((await git(["status"], os.tmpdir())).ok, false, "status itself is allowed (it just fails outside a repo)");
});

test("status parsing: branch, first commit, new/modified/deleted/renamed files", () => {
  const s = parseStatus("## No commits yet on main\n?? src/server.js\nA  package.json\n");
  assert.equal(s.branch, "main");
  assert.equal(s.firstCommit, true);
  assert.deepEqual(s.files.map((f) => `${f.status}${f.staged ? "+" : ""} ${f.path}`), ["new (untracked) src/server.js", "added+ package.json"]);
  const s2 = parseStatus("## main...origin/main [ahead 1]\n M src/a.js\n D old.js\nR  b.js -> c.js\n");
  assert.deepEqual(s2.files.map((f) => f.status), ["modified", "deleted", "renamed"]);
  assert.equal(s2.files[2].path, "c.js");
});

test("not a repository yet: explains Git, shows the commands to run, and proposes a .gitignore (nothing is written)", async (t) => {
  const { coach, project, last } = await setup(t);
  coach.handle("check");
  await waitFor(() => last("git-coach"), 5000, "coach");
  const view = last("git-coach");
  assert.equal(view.repo, false);
  assert.match(view.explanation, /records every version/);
  assert.ok(view.commands.includes("git init"));
  assert.ok(!fs.existsSync(path.join(project, ".git")), "Kiritan never runs git init herself");
  const proposal = last("proposal");
  assert.equal(proposal.files[0].label, "projects/shop/.gitignore");
  assert.ok(proposal.files[0].hunks.some((h) => h.text === ".env"), ".env is in the proposed .gitignore");
  assert.ok(!fs.existsSync(path.join(project, ".gitignore")), "proposed, not written");
});

test("a leaked key and an untracked .env: DANGER warnings with fixes, no commit command, and the AI never sees the key", async (t) => {
  const { coach, project, last } = await setup(t);
  run(project, "init");
  fs.writeFileSync(path.join(project, ".env"), `GROQ_API_KEY=${LEAKED}\n`);
  fs.writeFileSync(path.join(project, "src", "config.js"), `module.exports = { key: "${LEAKED}" };\n`);
  coach.handle("check");
  await waitFor(() => last("git-coach"), 5000, "coach");
  const view = last("git-coach");
  assert.equal(view.repo, true);
  const texts = view.warnings.map((w) => w.text).join("\n");
  assert.match(texts, /\.env would be committed/);
  assert.match(texts, /src\/config\.js line 1 has a Groq API key/);
  assert.ok(!texts.includes(LEAKED), "the warning never shows the key");
  assert.ok(!view.commands.some((c) => c.startsWith("git commit")), "no commit command until the secrets are fixed");
  assert.match(view.explanation, /Fix the warnings first/);
  assert.ok(!JSON.stringify(groq.requests).includes(LEAKED) && !JSON.stringify(ollama.requests).includes(LEAKED), "the key was removed before anything went to ANY AI (local or cloud)");
  const gitignore = last("proposal");
  assert.equal(gitignore.files[0].label, "projects/shop/.gitignore");
});

test("safe changes: a Conventional Commits message, and the exact git add / git commit commands to run yourself", async (t) => {
  const { coach, project, last } = await setup(t);
  run(project, "init");
  fs.writeFileSync(path.join(project, ".gitignore"), "node_modules/\n.env\n");
  run(project, "add", ".");
  run(project, "commit", "-m", "chore: initial commit");
  fs.writeFileSync(path.join(project, "src", "server.js"), "const express = require('express');\nconst app = express();\napp.get('/api/products', (req, res) => res.json([]));\n");
  coach.handle("check");
  await waitFor(() => last("git-coach")?.message, 5000, "coach");
  const view = last("git-coach");
  assert.equal(view.branch, "main");
  assert.deepEqual(view.recent, ["chore: initial commit"]);
  assert.deepEqual(view.files.map((f) => `${f.status} ${f.path}`), ["modified src/server.js"]);
  assert.deepEqual(view.warnings, []);
  assert.equal(view.message, "feat(products): add list route");
  assert.deepEqual(view.commands, ["git add src/server.js", 'git commit -m "feat(products): add list route"']);
  assert.match(ollama.requests.filter((r) => r.path === "/api/chat").at(-1).body.messages.at(-1).content, /api\/products/, "the message is based on the real diff");
  assert.equal(groq.requests.filter((r) => r.path.endsWith("/chat/completions")).length, 0, "M1 Step 3: the diff never went to Groq");
});

test("after you accept a change in a repository, a gentle reminder to commit (not more than every 10 minutes)", async (t) => {
  const { coach, mentor, project, events } = await setup(t);
  run(project, "init");
  await coach.nudge();
  assert.ok(events.some((e) => e.type === "info" && /since your last commit/.test(e.data.message)));
  const count = events.filter((e) => e.type === "info" && /since your last commit/.test(e.data.message)).length;
  await coach.nudge();
  assert.equal(events.filter((e) => e.type === "info" && /since your last commit/.test(e.data.message)).length, count, "rate-limited");
  assert.ok(mentor);
});
