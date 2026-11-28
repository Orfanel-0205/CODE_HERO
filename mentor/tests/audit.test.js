// M0 Step 3: the audit log (detection, not prevention). Every test uses its own temporary folders,
// never mentor/logs or the real key in %APPDATA%. Fake secrets are built at runtime.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { AuditLog, ZERO_MAC, aclProblems, windowsAcl } from "../audit.js";
import { Mentor, loadConfig } from "../core.js";
import { startFakeOllama } from "./helpers/fake-ollama.js";

const MENTOR = path.resolve(import.meta.dirname, "..");
const DAY = 24 * 60 * 60 * 1000;
const SEG1 = "audit-000001.jsonl";

function setup(t, options = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-audit-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, "audit");
  const secureDir = path.join(base, "secure");
  const make = (extra = {}) => new AuditLog({ dir, secureDir, ...options, ...extra });
  return { base, dir, secureDir, make };
}

async function filled(t, n = 5, options = {}) {
  const s = setup(t, options);
  const audit = s.make();
  assert.equal(audit.open().state, "ok");
  for (let i = 1; i <= n; i++) await audit.record("test.event", { i });
  return { ...s, audit };
}

const lines = (file) => fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
const writeLines = (file, list) => fs.writeFileSync(file, list.map((l) => `${l}\n`).join(""));
const records = (dir, name = SEG1) => lines(path.join(dir, name)).map((l) => JSON.parse(l));
const allRecords = (dir) => fs.readdirSync(dir).filter((n) => /^audit-\d{6}\.jsonl$/.test(n)).sort().flatMap((n) => records(dir, n));

test("a fresh log: every record is signed and chained, the anchor follows, and details are scrubbed", async (t) => {
  const { dir, audit, make } = await filled(t, 3);
  const fake = ["gsk", "A".repeat(30)].join("_");
  await audit.record("test.secret", { note: `token = "${fake}"`, where: path.join(os.homedir(), "Documents", "x.js") });
  const list = records(dir);
  assert.deepEqual(list.map((r) => r.seq), [1, 2, 3, 4]);
  assert.equal(list[0].prev, ZERO_MAC);
  for (let i = 1; i < list.length; i++) assert.equal(list[i].prev, list[i - 1].mac, "each record points at the one before it");
  const text = fs.readFileSync(path.join(dir, SEG1), "utf8");
  assert.ok(!text.includes(fake), "no secret in the audit log");
  assert.match(text, /~\\\\Documents/, "the home folder is written as ~");
  const result = make().verify();
  assert.deepEqual([result.ok, result.records, result.head.seq], [true, 4, 4]);
});

test("an EDITED record is caught, with its line number", async (t) => {
  const { dir, make } = await filled(t);
  const list = lines(path.join(dir, SEG1));
  list[2] = list[2].replace('"i":3', '"i":33');
  writeLines(path.join(dir, SEG1), list);
  const status = make().open();
  assert.equal(status.state, "failed");
  assert.match(status.message, /line 3 of audit-000001\.jsonl was changed/);
});

test("an INSERTED (duplicated) record and a DELETED record are both caught", async (t) => {
  const { dir, make } = await filled(t);
  const original = lines(path.join(dir, SEG1));
  writeLines(path.join(dir, SEG1), [...original.slice(0, 2), original[1], ...original.slice(2)]);
  assert.match(make().open().message, /line 3 of audit-000001\.jsonl is record #2 again \(a record was inserted or duplicated\)/);
  writeLines(path.join(dir, SEG1), [...original.slice(0, 2), ...original.slice(3)]);
  assert.match(make().open().message, /line 3 of audit-000001\.jsonl: record #3 is missing before it \(a record was deleted\)/);
});

test("a CUT-OFF end and a DELETED log are caught by the anchor", async (t) => {
  const { dir, make } = await filled(t);
  writeLines(path.join(dir, SEG1), lines(path.join(dir, SEG1)).slice(0, -1));
  assert.match(make().open().message, /the log ends at record #4, but the anchor says #5: records were cut off the end/);
  fs.rmSync(path.join(dir, SEG1));
  assert.match(make().open().message, /the log ends at record #0, but the anchor says #5/);
});

test("a WHOLE FILE REPLACED by a log signed with another key is caught", async (t) => {
  const { dir, make } = await filled(t);
  const other = await filled(t);
  fs.copyFileSync(path.join(other.dir, SEG1), path.join(dir, SEG1));
  assert.match(make().open().message, /line 1 of audit-000001\.jsonl was changed \(its signature doesn't match\)/);
});

test("the anchor itself: a changed anchor and a missing anchor are both failures", async (t) => {
  const { secureDir, make } = await filled(t);
  const anchorFile = fs.readdirSync(secureDir).find((n) => n.startsWith("anchor-"));
  const anchorPath = path.join(secureDir, anchorFile);
  const anchor = JSON.parse(fs.readFileSync(anchorPath, "utf8"));
  fs.writeFileSync(anchorPath, JSON.stringify({ ...anchor, seq: 3 }));
  assert.match(make().open().message, /the anchor was changed/);
  fs.rmSync(anchorPath);
  assert.match(make().open().message, /the anchor is missing/);
});

test("a crash between the log write and the anchor update: exactly ONE record ahead is accepted and recorded; two is not", async (t) => {
  const { dir, make } = await filled(t, 3);
  const errors = [];
  const crashing = make({ hooks: { beforeAnchor: (r) => { if (r.type === "crash.me") throw new Error("simulated crash"); } }, onError: (e) => errors.push(e.message) });
  assert.equal(crashing.open().state, "ok");
  assert.equal(await crashing.record("crash.me", {}), null, "the write 'crashed' before the anchor");
  assert.deepEqual(errors, ["simulated crash"]);
  const reopened = make();
  const status = reopened.open();
  assert.equal(status.state, "ok", status.message);
  await reopened.flush();
  const last = records(dir).at(-1);
  assert.equal(last.type, "anchor.advanced");
  assert.deepEqual([last.details.from, last.details.to], [3, 4]);
  assert.equal(reopened.verify().behindByOne, false, "the anchor matches again");

  const twice = make({ hooks: { beforeAnchor: () => { throw new Error("crash"); } }, onError: () => {} });
  twice.open();
  await twice.record("crash.me", {});
  await twice.record("crash.me", {});
  assert.match(make().open().message, /the log doesn't match its anchor/, "two records past the anchor is not a crash pattern");
});

test("NEVER re-anchors after a failure: recording pauses, the anchor stays byte-for-byte, and a reset needs a reason", async (t) => {
  const { dir, secureDir, make } = await filled(t);
  const anchorPath = path.join(secureDir, fs.readdirSync(secureDir).find((n) => n.startsWith("anchor-")));
  const list = lines(path.join(dir, SEG1));
  list[1] = list[1].replace('"i":2', '"i":22');
  writeLines(path.join(dir, SEG1), list);
  const anchorBefore = fs.readFileSync(anchorPath);
  const logBefore = fs.readFileSync(path.join(dir, SEG1));

  const audit = make();
  assert.equal(audit.open().state, "failed");
  assert.equal(await audit.record("after.failure", {}), null, "nothing is recorded into a broken chain");
  assert.deepEqual(fs.readFileSync(anchorPath), anchorBefore, "the anchor didn't move");
  assert.deepEqual(fs.readFileSync(path.join(dir, SEG1)), logBefore, "the log didn't change");

  await assert.rejects(audit.reset({ reason: "  " }), /needs a reason/);
  const record = await audit.reset({ reason: "I edited line 2 to test the audit" });
  assert.equal(record.type, "audit.reset");
  assert.equal(record.details.reason, "I edited line 2 to test the audit");
  assert.match(record.details.problem, /line 2 .* was changed/);
  assert.deepEqual(record.details.previousAnchor.seq, 5);
  const kept = path.join(dir, record.details.keptIn);
  assert.deepEqual(fs.readFileSync(path.join(kept, SEG1)), logBefore, "the broken file is kept, untouched, for you to look at");
  assert.equal(make().open().state, "ok", "the new chain checks out");
  await assert.rejects(make().reset({ reason: "again" }), /nothing to reset/);
});

test("the key: created once (exclusive create); a wrong-size or missing key is NEVER silently replaced", async (t) => {
  const { secureDir, make } = await filled(t);
  const keyFile = path.join(secureDir, "audit.key");
  const key = fs.readFileSync(keyFile);
  assert.equal(key.length, 32);
  make().createKey(); // a second "process" trying to create it: no-op
  assert.deepEqual(fs.readFileSync(keyFile), key);

  fs.writeFileSync(keyFile, Buffer.alloc(10, 1));
  const broken = make().open();
  assert.equal(broken.state, "unverifiable");
  assert.match(broken.message, /10 bytes instead of 32.*NOT replaced/);
  assert.equal(fs.readFileSync(keyFile).length, 10, "the broken key is still there");

  fs.rmSync(keyFile);
  const missing = make().open();
  assert.equal(missing.state, "unverifiable");
  assert.match(missing.message, /key is missing.*won't make a new key by itself/);
  assert.ok(!fs.existsSync(keyFile), "no new key appeared on its own");

  fs.writeFileSync(keyFile, Buffer.alloc(10, 1));
  const audit = make();
  audit.open();
  await audit.reset({ reason: "the key file was damaged" });
  assert.ok(fs.readdirSync(secureDir).some((n) => n.startsWith("audit.key.broken-")), "the broken key is kept aside");
  assert.equal(fs.readFileSync(keyFile).length, 32);
});

test("rotation: a new file at the size limit; closed files are fingerprinted (SHA-256) in the signed manifest", async (t) => {
  const { dir, make } = await filled(t, 20, { maxSegmentBytes: 1500 });
  const files = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
  assert.ok(files.length >= 3, files.join(", "));
  const types = allRecords(dir).map((r) => r.type);
  assert.ok(types.includes("rotate.close") && types.includes("rotate.open"));
  assert.equal(make().verify().ok, true);

  const closed = path.join(dir, SEG1);
  const original = fs.readFileSync(closed);
  fs.writeFileSync(closed, original.toString("utf8").replace(/\n/g, "\r\n")); // same records, different bytes
  assert.match(make().open().message, /audit-000001\.jsonl was changed after it was closed/);
  fs.writeFileSync(closed, original);
  const manifestPath = path.join(dir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.segments[0].lastSeq += 1;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.match(make().open().message, /manifest\.json was changed/);
});

test("retention: an UNRECORDED prune is caught; a real prune is recorded first and leaves a tombstone", async (t) => {
  const s = await filled(t, 20, { maxSegmentBytes: 1500 });
  fs.copyFileSync(path.join(s.dir, SEG1), path.join(s.base, "seg1-backup"));
  fs.rmSync(path.join(s.dir, SEG1));
  assert.match(s.make().open().message, /audit-000001\.jsonl is missing, and no tombstone records its removal/);
  fs.copyFileSync(path.join(s.base, "seg1-backup"), path.join(s.dir, SEG1));

  const later = s.make({ now: () => new Date(Date.now() + 400 * DAY) });
  assert.equal(later.open().state, "ok");
  await later.flush();
  const manifest = JSON.parse(fs.readFileSync(path.join(s.dir, "manifest.json"), "utf8"));
  assert.ok(manifest.tombstones.length >= 2, JSON.stringify(manifest));
  // Pruning itself appends records, which may close a NEW file (dated "now + 400 days"): only old files must be gone.
  assert.ok(manifest.segments.every((x) => new Date(x.closedAt).getTime() > Date.now()), JSON.stringify(manifest.segments));
  assert.ok(!fs.existsSync(path.join(s.dir, SEG1)), "the old file is gone");
  const pruned = allRecords(s.dir).filter((r) => r.type === "retention.pruned");
  assert.equal(pruned.length, manifest.tombstones.length, "every prune was recorded before the delete");
  assert.equal(pruned[0].details.segment, SEG1);
  assert.equal(s.make().verify().ok, true, "the chain still checks out through the tombstones");
});

test("a half-written last line is quarantined and cut back (chain.repaired); a missing newline alone is just completed", async (t) => {
  const { dir, make } = await filled(t);
  const partial = '{"v":1,"seq":6,"time":"2026-11-28T0';
  fs.appendFileSync(path.join(dir, SEG1), partial);
  const audit = make();
  assert.equal(audit.open().state, "ok");
  await audit.flush();
  const quarantine = path.join(dir, "quarantine");
  assert.equal(fs.readFileSync(path.join(quarantine, fs.readdirSync(quarantine)[0]), "utf8"), partial, "the bytes are kept, not thrown away");
  const repaired = records(dir).at(-1);
  assert.equal(repaired.type, "chain.repaired");
  assert.equal(repaired.details.quarantinedBytes, partial.length);

  const text = fs.readFileSync(path.join(dir, SEG1), "utf8");
  fs.writeFileSync(path.join(dir, SEG1), text.slice(0, -1)); // only the final newline is lost
  const again = make();
  assert.equal(again.open().state, "ok");
  await again.flush();
  assert.equal(records(dir).at(-1).details.completed, true);
  assert.equal(fs.readdirSync(quarantine).length, 1, "nothing new quarantined");
});

test("two writers at once (two instances, then two real processes): one unbroken chain", async (t) => {
  const { dir, secureDir, make } = setup(t);
  const a = make();
  const b = make();
  assert.equal(a.open().state, "ok");
  assert.equal(b.open().state, "ok");
  await Promise.all(Array.from({ length: 15 }, (_, i) => [a.record("a.event", { i }), b.record("b.event", { i })]).flat());
  let result = make().verify();
  assert.deepEqual([result.ok, result.records], [true, 30], result.problem);

  const writer = path.join(MENTOR, "tests", "helpers", "audit-writer.mjs");
  const runWriter = (label) => new Promise((resolve) => {
    const child = spawn(process.execPath, [writer, dir, secureDir, "15", label], { stdio: "pipe" });
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    child.on("exit", (code) => resolve({ code, err }));
  });
  const [p1, p2] = await Promise.all([runWriter("p1"), runWriter("p2")]);
  assert.deepEqual([p1.code, p2.code], [0, 0], `${p1.err}${p2.err}`);
  result = make().verify();
  assert.equal(result.ok, true, result.problem);
  assert.equal(allRecords(dir).filter((r) => r.type === "writer.event").length, 30);
});

test("a stale lock left by a crashed Kiritan is cleared and recorded", async (t) => {
  const { dir, audit } = await filled(t, 2);
  fs.writeFileSync(path.join(dir, "audit.lock"), JSON.stringify({ pid: 999999, at: Date.now() - 60_000 }));
  const record = await audit.record("after.stale", {});
  assert.equal(record.type, "after.stale");
  const stale = records(dir).find((r) => r.type === "lock.stale");
  assert.equal(stale.details.pid, 999999);
});

test("the witness (committed to Git) catches a history rewrite even by someone WITH the key; a reset marks old lines", async (t) => {
  const s = await filled(t, 4);
  const witnessFile = path.join(s.base, "audit-witness.md");
  const withWitness = s.make({ witnessFile });
  assert.equal(withWitness.writeWitness().seq, 4);
  assert.match(fs.readFileSync(witnessFile, "utf8"), /\| \S+ \| 4 \| [0-9a-f]{64} \|/);

  // Someone with the key rewrites the whole history and re-signs it (the limit of a same-user attacker).
  const forger = setup(t);
  fs.mkdirSync(forger.secureDir, { recursive: true });
  fs.copyFileSync(path.join(s.secureDir, "audit.key"), path.join(forger.secureDir, "audit.key"));
  const fake = forger.make();
  fake.open();
  for (let i = 1; i <= 4; i++) await fake.record("test.event", { i: i === 2 ? 999 : i });
  fs.copyFileSync(path.join(forger.dir, SEG1), path.join(s.dir, SEG1));
  const forged = s.make();
  forged.key = fs.readFileSync(path.join(s.secureDir, "audit.key"));
  const last = records(s.dir).at(-1);
  forged.writeAnchor({ segment: SEG1, seq: last.seq, mac: last.mac });
  assert.equal(s.make().verify().ok, true, "HONEST LIMIT: without a witness, a key holder's rewrite isn't detectable");
  const caught = s.make({ witnessFile }).verify();
  assert.equal(caught.ok, false);
  assert.match(caught.problem, /record #4 doesn't match the witness you committed/);

  const resetter = s.make({ witnessFile });
  await resetter.reset({ reason: "test of the witness" });
  assert.match(fs.readFileSync(witnessFile, "utf8"), /\| \S+ \| reset \| \(a new audit chain started: test of the witness\) \|/);
  assert.equal(s.make({ witnessFile }).verify().ok, true, "witness lines from before the reset belong to the old chain");
});

test("permissions: the SDDL check flags anything beyond you and SYSTEM (unit)", () => {
  const me = "S-1-5-21-1-2-3-1001";
  assert.deepEqual(aclProblems(`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${me})`, { userSid: me, isDir: true }), []);
  assert.deepEqual(aclProblems(`D:AI(A;ID;FA;;;SY)(A;ID;FA;;;${me})`, { userSid: me, isDir: false }), [], "a file inside inherits: fine");
  assert.deepEqual(aclProblems(`D:AI(A;;FR;;;WD)(A;ID;FA;;;SY)(A;ID;FA;;;${me})`, { userSid: me, isDir: false }), ["it also allows Everyone"]);
  assert.deepEqual(aclProblems(`D:AI(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${me})`, { userSid: me, isDir: true }), ["it inherits permissions from its parent folder", "it also allows Administrators"]);
});

test("permissions: REAL Windows ACLs on a temporary key folder, a widened ACL is reported, audit:acl fixes it", { skip: process.platform !== "win32" }, async (t) => {
  const { secureDir, make } = setup(t, { acl: windowsAcl });
  const audit = make();
  const status = audit.open();
  assert.equal(status.state, "ok");
  assert.equal(status.aclWarning, null, status.aclWarning);
  const sid = windowsAcl.currentSid();
  assert.deepEqual(aclProblems(windowsAcl.read(secureDir), { userSid: sid, isDir: true }), [], "only you and SYSTEM, not inherited");
  await audit.record("x", {});
  execFileSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "icacls.exe"), [path.join(secureDir, "audit.key"), "/grant", "*S-1-1-0:R"], { stdio: "pipe" });
  const widened = make().open();
  assert.match(widened.aclWarning, /wider than they should be \(besides you and SYSTEM, it allows Everyone\)\..*audit:acl/);
  assert.equal(make().reapplyAcl(), null, "after audit:acl, the warning is gone");
});

test("the CLI: verify exits 0 / 1 / 2, reset needs a reason, and nothing is printed that isn't needed", async (t) => {
  const { base, dir, secureDir } = await filled(t, 3);
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [path.join(MENTOR, "scripts", "audit.mjs"), ...args], { encoding: "utf8", env: { ...process.env, MENTOR_LOG_DIR: base, MENTOR_SECURE_DIR: secureDir } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  let r = cli("verify");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /✓ Audit log checked: 3 records, every one signed and chained; the anchor matches record #3/);
  const list = lines(path.join(dir, SEG1));
  list[0] = list[0].replace('"i":1', '"i":11');
  writeLines(path.join(dir, SEG1), list);
  r = cli("verify");
  assert.equal(r.code, 1);
  assert.match(r.out, /✖ Audit check FAILED: line 1 of audit-000001\.jsonl was changed/);
  assert.match(r.out, /Nothing was changed or re-anchored/);
  assert.equal(cli("reset").code, 1, "no reason, no reset");
  r = cli("reset", "--reason", "testing the CLI");
  assert.equal(r.code, 0, r.out);
  assert.equal(cli("verify").code, 0);
  fs.rmSync(path.join(secureDir, "audit.key"));
  r = cli("verify");
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /can't be checked: The audit key is missing/);
});

test("Kiritan records what she does (AI requests, start/stop) without the question; a failed check is announced at startup", async (t) => {
  const ollama = await startFakeOllama();
  t.after(() => ollama.close());
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-audit-core-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logDir = path.join(root, "logs");
  const start = async () => {
    const config = loadConfig({ ollamaUrl: ollama.url, watchFolders: ["lessons"] }, { file: null });
    const mentor = new Mentor({ config, root, logDir });
    const events = [];
    const emit = mentor.emit.bind(mentor);
    mentor.emit = (type, data) => { events.push({ type, data }); return emit(type, data); };
    await mentor.start({ watch: false, warmUp: false });
    return { mentor, events };
  };
  const first = await start();
  assert.equal(first.mentor.auditStatus.state, "ok");
  assert.ok(first.events.some((e) => e.type === "audit-status" && e.data.state === "ok"));
  await first.mentor.ask("what is a closure in my private project?");
  await first.mentor.shutdown();
  const auditDir = path.join(logDir, "audit");
  const types = records(auditDir).map((r) => r.type);
  assert.deepEqual([types[0], types.includes("ai.request"), types.at(-1)], ["kiritan.started", true, "kiritan.stopped"]);
  const request = records(auditDir).find((r) => r.type === "ai.request");
  assert.deepEqual([request.details.kind, request.details.brain, request.details.hiddenSecrets], ["question", "local", 0]);
  assert.ok(!fs.readFileSync(path.join(auditDir, SEG1), "utf8").includes("closure"), "the question itself is never in the audit log");

  const list = lines(path.join(auditDir, SEG1));
  list[0] = list[0].replace("kiritan.started", "kiritan.STARTED");
  writeLines(path.join(auditDir, SEG1), list);
  const second = await start();
  try {
    assert.equal(second.mentor.auditStatus.state, "failed");
    assert.ok(second.events.some((e) => e.type === "info" && e.data.level === "warn" && /🛡 Audit check FAILED: line 1 of audit-000001\.jsonl was changed/.test(e.data.message)), "announced at startup");
  } finally {
    // Shut down BEFORE the folder is deleted: shutdown waits for the sandbox self-test, and Windows can't delete a
    // folder a running process uses (M0 Step 5: this cleanup failed with EPERM when the order was the other way).
    await second.mentor.shutdown();
  }
});

test("M0 Step 7: daily logs older than 90 days are deleted, each one AUDITED first; with a broken audit log, none are", async (t) => {
  const ollama = await startFakeOllama();
  t.after(() => ollama.close());
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-retention-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logDir = path.join(root, "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const day = (ago) => {
    const d = new Date(Date.now() - ago * DAY);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.md`;
  };
  const old = day(120);
  const recent = day(10);
  for (const name of [old, recent, "notes.md"]) fs.writeFileSync(path.join(logDir, name), "## a review\n");
  const start = async () => {
    const mentor = new Mentor({ config: loadConfig({ ollamaUrl: ollama.url, watchFolders: ["lessons"] }, { file: null }), root, logDir });
    await mentor.start({ watch: false, warmUp: false });
    return mentor;
  };

  const first = await start();
  assert.deepEqual(await first.logPruning, [old]);
  await first.shutdown();
  assert.deepEqual(fs.readdirSync(logDir).filter((n) => n.endsWith(".md")).sort(), [recent, "notes.md"].sort(), "the recent log and other files stay");
  const pruned = records(path.join(logDir, "audit")).find((r) => r.type === "retention.log-pruned");
  assert.deepEqual(pruned.details, { file: old, olderThanDays: 90 }, "the deletion is in the audit log");

  // Break the audit chain, then put an old log back: it must NOT be deleted without a record.
  const segment = path.join(logDir, "audit", SEG1);
  writeLines(segment, lines(segment).map((l, i) => (i === 0 ? l.replace("kiritan.started", "kiritan.STARTED") : l)));
  fs.writeFileSync(path.join(logDir, old), "## an old review\n");
  const second = await start();
  try {
    assert.equal(second.auditStatus.state, "failed");
    assert.deepEqual(await second.logPruning, []);
    assert.ok(fs.existsSync(path.join(logDir, old)), "not recorded → not deleted (fail closed)");
  } finally {
    await second.shutdown();
  }
});
