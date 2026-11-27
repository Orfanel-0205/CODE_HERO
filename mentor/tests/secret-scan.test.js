// M0: the staged-file secret scan and the pre-commit hook, on REAL temporary Git repositories.
// Fake secrets are built at runtime (never stored as one key-shaped literal).

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { scanStaged } from "../secret-scan.js";

const MENTOR = path.resolve(import.meta.dirname, "..");
const ROOT = path.resolve(MENTOR, "..");
const FAKE_KEY = ["gsk", "Q".repeat(20) + "w".repeat(32)].join("_");
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main", "-c", "core.autocrlf=false", ...args], { cwd, stdio: "pipe" }).toString();

function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-scan-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, "init");
  return dir;
}

// The real CLI, run inside a temporary repository.
function cli(cwd) {
  const r = spawnSync(process.execPath, [path.join(MENTOR, "scripts", "scan-secrets.mjs")], { cwd, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test("not a repository: the scan says so (exit 2), it doesn't pretend everything is fine", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-noscan-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal((await scanStaged({ cwd: dir })).ok, false);
  const r = cli(dir);
  assert.equal(r.code, 2);
  assert.match(r.out, /isn't a Git repository yet/);
});

test("clean staged files: exit 0", async (t) => {
  const dir = repo(t);
  fs.writeFileSync(path.join(dir, "app.js"), "const key = process.env.GROQ_API_KEY;\n");
  fs.writeFileSync(path.join(dir, ".env.example"), "GROQ_API_KEY=your-key-here\n");
  git(dir, "add", ".");
  const result = await scanStaged({ cwd: dir });
  assert.deepEqual([result.files, result.findings], [2, []]);
  assert.equal(cli(dir).code, 0);
});

test("a staged secret: file and line are reported, the value is NEVER printed, exit 1", async (t) => {
  const dir = repo(t);
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "config.js"), `// settings\nmodule.exports = { key: "${FAKE_KEY}" };\n`);
  git(dir, "add", ".");
  const result = await scanStaged({ cwd: dir });
  assert.deepEqual(result.findings, [{ file: "src/config.js", line: 2, label: "Groq API key" }]);
  const r = cli(dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /src\/config\.js:2 {2}Groq API key/);
  assert.ok(!r.out.includes(FAKE_KEY), "the CLI output never contains the secret");
});

test("a staged .env file is reported as a secret file (and so is its content)", async (t) => {
  const dir = repo(t);
  fs.writeFileSync(path.join(dir, ".env"), `GROQ_API_KEY=${FAKE_KEY}\n`);
  git(dir, "add", "-f", ".env");
  const labels = (await scanStaged({ cwd: dir })).findings.map((f) => `${f.file}:${f.line}:${f.label}`);
  assert.ok(labels.includes(".env:null:a secret file (it belongs in .gitignore, not in Git)"), labels.join("\n"));
  assert.ok(labels.some((l) => l.startsWith(".env:1:")), "its content is scanned too");
});

test("it checks the STAGED version: a fix on disk that wasn't `git add`-ed again is still reported", async (t) => {
  const dir = repo(t);
  const file = path.join(dir, "app.js");
  fs.writeFileSync(file, `const key = "${FAKE_KEY}";\n`);
  git(dir, "add", "app.js");
  fs.writeFileSync(file, "const key = process.env.GROQ_API_KEY;\n"); // fixed on disk only
  assert.equal((await scanStaged({ cwd: dir })).findings.length, 1, "the staged (old) version would be committed");
  git(dir, "add", "app.js");
  assert.equal((await scanStaged({ cwd: dir })).findings.length, 0, "after git add, the fixed version is what's staged");
  fs.writeFileSync(file, `const key = "${FAKE_KEY}";\n`); // a secret on disk, NOT staged
  assert.equal((await scanStaged({ cwd: dir })).findings.length, 0, "unstaged changes aren't part of the commit");
});

test("binary files are skipped (no false alarms from images), but LISTED as not scanned instead of counted as checked", async (t) => {
  const dir = repo(t);
  fs.writeFileSync(path.join(dir, "logo.png"), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]), Buffer.from(FAKE_KEY)]));
  fs.writeFileSync(path.join(dir, "app.js"), "const a = 1;\n");
  git(dir, "add", ".");
  const result = await scanStaged({ cwd: dir });
  assert.deepEqual(result.findings, []);
  assert.deepEqual([result.files, result.scanned, result.notScanned], [2, 1, [{ file: "logo.png", reason: "binary" }]]);
  const r = cli(dir);
  assert.equal(r.code, 0, "an image alone doesn't stop the commit");
  assert.match(r.out, /2 staged files, 1 scanned/);
  assert.match(r.out, /1 file NOT scanned \(check them yourself\):\n {4}logo\.png {2}\(binary\)/);
});

test("regression (after the first commit, 2026-11-28): secrets in UTF-16 files are found (PowerShell 5.1's > writes UTF-16)", async (t) => {
  const dir = repo(t);
  const line = `GROQ_KEY_BACKUP = "${FAKE_KEY}"\r\n`;
  const le = Buffer.from(line, "utf16le");
  fs.writeFileSync(path.join(dir, "le-bom.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), le]));
  fs.writeFileSync(path.join(dir, "be-bom.txt"), Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(le).swap16()]));
  fs.writeFileSync(path.join(dir, "le-no-bom.txt"), le);
  fs.writeFileSync(path.join(dir, "utf8-bom.txt"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(line)]));
  git(dir, "add", ".");
  const result = await scanStaged({ cwd: dir });
  assert.deepEqual(result.findings.map((f) => `${f.file}:${f.line}`).sort(), ["be-bom.txt:1", "le-bom.txt:1", "le-no-bom.txt:1", "utf8-bom.txt:1"]);
  assert.deepEqual([result.scanned, result.notScanned], [4, []]);
  const r = cli(dir);
  assert.equal(r.code, 1);
  assert.ok(!r.out.includes(FAKE_KEY), "the value is never printed");
});

test("the pre-commit hook really STOPS a commit with a secret, and allows it once fixed", async (t) => {
  const dir = repo(t);
  // The hook calls mentor/scripts/scan-secrets.mjs from the repository root, like in CODE_HERO.
  fs.mkdirSync(path.join(dir, "mentor", "scripts"), { recursive: true });
  for (const f of ["privacy.js", "secret-scan.js", "scripts/scan-secrets.mjs"]) fs.copyFileSync(path.join(MENTOR, f), path.join(dir, "mentor", f));
  fs.writeFileSync(path.join(dir, "mentor", "package.json"), '{ "type": "module" }\n');
  fs.mkdirSync(path.join(dir, ".githooks"));
  fs.copyFileSync(path.join(ROOT, ".githooks", "pre-commit"), path.join(dir, ".githooks", "pre-commit"));
  git(dir, "config", "core.hooksPath", ".githooks");

  fs.writeFileSync(path.join(dir, "app.js"), `const key = "${FAKE_KEY}";\n`);
  git(dir, "add", ".");
  const blocked = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "feat: add app"], { cwd: dir, encoding: "utf8" });
  assert.notEqual(blocked.status, 0, "the commit was refused");
  assert.match(`${blocked.stdout}${blocked.stderr}`, /Commit stopped by the secret scan/);
  assert.ok(!`${blocked.stdout}${blocked.stderr}`.includes(FAKE_KEY));
  assert.equal(spawnSync("git", ["rev-parse", "--verify", "HEAD"], { cwd: dir }).status, 128, "no commit exists");

  fs.writeFileSync(path.join(dir, "app.js"), "const key = process.env.GROQ_API_KEY;\n");
  git(dir, "add", "app.js");
  const ok = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "feat: add app"], { cwd: dir, encoding: "utf8" });
  assert.equal(ok.status, 0, `${ok.stdout}${ok.stderr}`);
  assert.match(`${ok.stdout}`, /No secrets found|feat: add app/);
});
