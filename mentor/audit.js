// The audit log (M0 Step 3). DETECTION, not prevention.
//
// What it is: JSON Lines files (mentor/logs/audit/audit-000001.jsonl, ...). Every record is signed with HMAC-SHA256
// and chained to the record before it (prev = the previous record's mac). The secret key and an "anchor" (the newest
// record's number and mac) live OUTSIDE the log, in %APPDATA%\CODE_HERO\audit-secure\, a folder whose Windows ACL
// allows only you and SYSTEM.
//
// What it detects (anyone WITHOUT the key):
//   - an edited, inserted, deleted or reordered record (its mac or the chain breaks)
//   - a cut-off end, or a deleted log (the anchor is ahead of the log)
//   - a whole file replaced (nothing verifies with the key)
//   - a closed file changed later (its SHA-256 is in the signed manifest)
//   - an old file removed without a recorded prune (the manifest still lists it; no tombstone)
// What it does NOT do:
//   - stop anything. It's detection.
//   - protect against a program running as YOU: it can read the key and re-sign everything. ACLs stop other users,
//     not your own programs. The optional witness (npm run audit:anchor → a file you commit to Git) still catches a
//     rewrite of anything recorded before the witness line.
// On a failed check it NEVER re-anchors by itself: recording pauses and the anchor stays as it was, until you run
// `npm run audit:reset -- --reason "..."`, which keeps the broken files and records why.
//
// Crash safety: one write + fsync per record; the anchor is written to a temp file, then renamed. If Kiritan stops
// between the two, the log is exactly ONE record ahead of the anchor: that case (and only that) is accepted, and an
// anchor.advanced record says so. A half-written last line is moved to audit/quarantine/ and chain.repaired is recorded.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { scrubDeep, scrubText } from "./privacy.js";

export const ZERO_MAC = "0".repeat(64);
export const DEFAULT_LOG_DIR = path.join(import.meta.dirname, "logs");
export const WITNESS_FILE = path.join(import.meta.dirname, "docs", "audit-witness.md");
const SEGMENT = /^audit-(\d{6})\.jsonl$/;
const segName = (n) => `audit-${String(n).padStart(6, "0")}.jsonl`;
const segNumber = (name) => Number(SEGMENT.exec(name)?.[1] ?? 0);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const DAY_MS = 24 * 60 * 60 * 1000;

/** Records hold labels and counts, never file contents: long strings are cut (this also keeps every line small). */
function limitStrings(value, max = 500) {
  if (typeof value === "string") return value.length > max ? `${value.slice(0, max)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => limitStrings(v, max));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, limitStrings(v, max)]));
  return value;
}

/** JSON with sorted keys, so the same record always gives the same bytes to sign. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Where the key and anchors live. Tests and window tests always use their own folder. */
export function defaultSecureDir() {
  if (process.env.MENTOR_SECURE_DIR) return process.env.MENTOR_SECURE_DIR;
  if (process.env.NODE_TEST_CONTEXT) return null; // under `node --test`: never the real key
  return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "CODE_HERO", "audit-secure");
}

// ---------- Windows ACLs (prevention against OTHER users only) ----------
// SIDs, not names: "SYSTEM" and "Administrators" have different names in other Windows languages.
// Full paths: in Git Bash, a plain `whoami` is a different program (found while building this, 2026-11-28).

const SYSTEM32 = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
const SYSTEM_SIDS = new Set(["SY", "S-1-5-18"]);

export const windowsAcl = {
  available: process.platform === "win32",
  currentSid() {
    const out = execFileSync(path.join(SYSTEM32, "whoami.exe"), ["/user", "/fo", "csv", "/nh"], { windowsHide: true }).toString();
    const sid = out.match(/"(S-1-[\d-]+)"/)?.[1];
    if (!sid) throw new Error("couldn't read your Windows user SID");
    return sid;
  },
  /** The folder: no inherited permissions, full control for you and SYSTEM only; files inside inherit that. */
  restrict(dir, sid) {
    execFileSync(path.join(SYSTEM32, "icacls.exe"), [dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F"], { windowsHide: true, stdio: "pipe" });
  },
  /** The ACL as SDDL text, e.g. D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;S-1-5-21-...). */
  read(target) {
    const tmp = path.join(os.tmpdir(), `kiritan-acl-${process.pid}-${crypto.randomBytes(4).toString("hex")}.txt`);
    try {
      execFileSync(path.join(SYSTEM32, "icacls.exe"), [target, "/save", tmp], { windowsHide: true, stdio: "pipe" });
      return fs.readFileSync(tmp).toString("utf16le").replace(/^\uFEFF/, "").split(/\r?\n/)[1] ?? "";
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  },
};

/**
 * Checks an SDDL string: only you and SYSTEM may be allowed in; a folder must not inherit (P).
 * Returns a list of problems in plain words (empty = fine).
 */
export function aclProblems(sddl, { userSid, isDir }) {
  const problems = [];
  const dacl = String(sddl).match(/D:([A-Z]*)((?:\([^)]*\))*)/);
  if (!dacl) return ["its permissions couldn't be read"];
  if (isDir && !dacl[1].includes("P")) problems.push("it inherits permissions from its parent folder");
  for (const ace of dacl[2].match(/\(([^)]*)\)/g) ?? []) {
    const [type, , , , , sid] = ace.slice(1, -1).split(";");
    if (type !== "A") continue; // deny entries only take access away
    if (!SYSTEM_SIDS.has(sid) && sid !== userSid) problems.push(`it also allows ${sid === "WD" ? "Everyone" : sid === "BA" ? "Administrators" : sid === "BU" ? "Users" : sid === "AU" ? "Authenticated Users" : sid}`);
  }
  return problems;
}

// ---------- The log ----------

export class AuditLog {
  /**
   * dir: the log folder (mentor/logs/audit). secureDir: the key + anchors folder.
   * acl: windowsAcl (or a fake in tests, or null = don't touch permissions). witnessFile: a committed witness, or null.
   * hooks.beforeAnchor: tests use it to simulate a crash between the log write and the anchor update.
   */
  constructor({ dir, secureDir, acl = null, witnessFile = null, maxSegmentBytes = 5 * 1024 * 1024, retentionDays = 365, lockStaleMs = 30_000, now = () => new Date(), onError = null, hooks = {} }) {
    this.dir = path.resolve(dir);
    this.secureDir = path.resolve(secureDir);
    this.acl = acl;
    this.witnessFile = witnessFile;
    this.maxSegmentBytes = maxSegmentBytes;
    this.retentionDays = retentionDays;
    this.lockStaleMs = lockStaleMs;
    this.now = now;
    this.onError = onError;
    this.hooks = hooks;
    this.keyFile = path.join(this.secureDir, "audit.key");
    // One anchor per log folder (tests and window tests use other log folders with their own anchors).
    this.anchorFile = path.join(this.secureDir, `anchor-${sha256(this.dir.toLowerCase()).slice(0, 16)}.json`);
    this.manifestFile = path.join(this.dir, "manifest.json");
    this.lockFile = path.join(this.dir, "audit.lock");
    this.key = null;
    this.paused = true; // nothing is recorded until open() checked the chain
    this.queue = Promise.resolve();
    this.status = { state: "off", message: "The audit log isn't open yet." };
  }

  sign(text) {
    return crypto.createHmac("sha256", this.key).update(text).digest("hex");
  }

  // ---------- Opening: key, permissions, repair, check ----------

  /** Opens the log and checks the whole chain. Returns the status (also kept in this.status). Never throws. */
  open() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const aclWarning = this.prepareSecureDir();
      const key = this.loadKey();
      if (key.problem) return this.setStatus("unverifiable", key.problem, { aclWarning });
      if (key.missing) {
        if (this.hasHistory()) {
          return this.setStatus("unverifiable", "The audit key is missing, so the existing log can't be checked. Kiritan won't make a new key by itself (that would hide the old history).", { aclWarning });
        }
        this.createKey();
        const created = this.loadKey();
        if (!created.key) return this.setStatus("unverifiable", created.problem ?? "The new audit key couldn't be read.", { aclWarning });
        this.key = created.key;
      } else {
        this.key = key.key;
      }
      // Repair, check and (only in the one allowed crash case) advance the anchor, all under the lock.
      const result = this.withLockSync((stale) => {
        const repaired = this.repairTail();
        const checked = this.verify();
        if (!checked.ok) return checked;
        this.paused = false;
        if (stale) this.append([{ type: "lock.stale", details: stale }]);
        if (checked.behindByOne) {
          // Kiritan stopped between writing a record and updating the anchor: accept exactly that, and say so.
          this.writeAnchor(checked.head);
          this.append([{ type: "anchor.advanced", details: { from: checked.anchor.seq, to: checked.head.seq, reason: "Kiritan stopped between writing a record and updating the anchor" } }]);
        }
        if (repaired) this.append([{ type: "chain.repaired", details: repaired }]);
        this.cleanupTombstoned();
        return checked;
      });
      if (!result.ok) return this.setStatus(result.state, result.problem, { aclWarning, records: result.records });
      this.queue = this.queue.then(() => this.withLock(() => this.pruneOld())).catch((err) => this.onError?.(err));
      return this.setStatus("ok", `${result.records} record${result.records === 1 ? "" : "s"}, chain checked at start`, { aclWarning, records: result.records, head: result.head, partialTail: result.partialTail });
    } catch (err) {
      return this.setStatus("unverifiable", `The audit log couldn't be opened: ${err.message}`);
    }
  }

  setStatus(state, message, extra = {}) {
    if (state !== "ok") this.paused = true;
    this.status = { state, message, ...extra };
    return this.status;
  }

  /** Creates the secure folder with a restrictive ACL the first time; checks the ACL every time. Returns a warning or null. */
  prepareSecureDir() {
    const isNew = !fs.existsSync(this.secureDir);
    fs.mkdirSync(this.secureDir, { recursive: true });
    if (!this.acl) return null;
    if (!this.acl.available) return "Windows permissions weren't applied (this isn't Windows).";
    try {
      const sid = this.acl.currentSid();
      if (isNew) this.acl.restrict(this.secureDir, sid);
      // One short sentence, not a list per file (the first screenshot showed a wall of repeated account IDs).
      const extra = new Set();
      let inherits = false;
      for (const [target, isDir] of [[this.secureDir, true], [this.keyFile, false], [this.anchorFile, false]]) {
        if (!fs.existsSync(target)) continue;
        for (const p of aclProblems(this.acl.read(target), { userSid: sid, isDir })) {
          if (p.startsWith("it inherits")) inherits = true;
          else extra.add(p.replace("it also allows ", ""));
        }
      }
      if (!extra.size && !inherits) return null;
      // Known groups by name; other accounts as a count (raw SIDs are long and mean nothing to a reader:
      // the length check in the window test caught 493 characters). `icacls "<folder>"` shows them all.
      const named = [...extra].filter((n) => !n.startsWith("S-1-"));
      const others = extra.size - named.length;
      const who = [...named, ...(others ? [`${others} other account${others === 1 ? "" : "s"}`] : [])];
      const parts = [];
      if (extra.size) parts.push(`besides you and SYSTEM, it allows ${who.join(" and ")}`);
      if (inherits) parts.push("it inherits permissions from its parent folder");
      return `The audit key folder's permissions are wider than they should be (${parts.join("; ")}). Other Windows accounts may be able to read the key. Fix: npm.cmd --prefix mentor run audit:acl`;
    } catch (err) {
      return `The audit key folder's permissions couldn't be checked (${err.message}).`;
    }
  }

  loadKey() {
    if (!fs.existsSync(this.keyFile)) return { missing: true };
    for (let attempt = 0; attempt < 20; attempt++) {
      let buf;
      try {
        buf = fs.readFileSync(this.keyFile);
      } catch (err) {
        return { problem: `The audit key can't be read (${err.code ?? err.message}), so the log can't be checked. It was NOT replaced.` };
      }
      if (buf.length === 32) return { key: buf };
      // Another Kiritan may be writing a brand-new key right now: give it a moment before calling it broken.
      const age = Date.now() - fs.statSync(this.keyFile).mtimeMs;
      if (buf.length !== 0 || age > 2000) return { problem: `The audit key has ${buf.length} bytes instead of 32, so the log can't be checked. It was NOT replaced.` };
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    return { problem: "The audit key stayed empty, so the log can't be checked. It was NOT replaced." };
  }

  /** Exactly once: exclusive create ("wx") fails if another process made the key first, so two can't race. */
  createKey() {
    let fd;
    try {
      fd = fs.openSync(this.keyFile, "wx");
    } catch (err) {
      if (err.code === "EEXIST") return; // someone else created it: use theirs
      throw err;
    }
    try {
      fs.writeSync(fd, crypto.randomBytes(32));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  hasHistory() {
    return fs.existsSync(this.anchorFile) || fs.existsSync(this.manifestFile) || this.segmentFiles().length > 0;
  }

  segmentFiles() {
    try {
      return fs.readdirSync(this.dir).filter((n) => SEGMENT.test(n)).sort();
    } catch {
      return [];
    }
  }

  /** A half-written last line (Kiritan stopped mid-write): completed if it's a valid record, else quarantined. */
  repairTail() {
    const { manifest, problem } = this.readManifest();
    if (problem) return null; // a changed manifest: don't touch anything, the check will fail
    const name = segName(this.currentSegmentNumber(manifest));
    const file = path.join(this.dir, name);
    if (!fs.existsSync(file)) return null;
    const buf = fs.readFileSync(file);
    if (!buf.length || buf[buf.length - 1] === 0x0a) return null;
    const cut = buf.lastIndexOf(0x0a) + 1;
    const tail = buf.subarray(cut);
    // Only the newline missing? Then it's a complete record: just finish the line.
    try {
      const record = JSON.parse(tail.toString("utf8"));
      const before = buf.subarray(0, cut).toString("utf8").split("\n").filter(Boolean).at(-1);
      const prev = before ? JSON.parse(before) : null;
      const { mac, ...body } = record;
      if (mac === this.sign(canonical(body)) && record.prev === (prev ? prev.mac : record.prev)) {
        fs.appendFileSync(file, "\n");
        return { segment: name, completed: true };
      }
    } catch { /* not a complete record */ }
    const qdir = path.join(this.dir, "quarantine");
    fs.mkdirSync(qdir, { recursive: true });
    const saved = path.join(qdir, `${name}.${this.now().toISOString().replace(/[:.]/g, "-")}.partial`);
    fs.writeFileSync(saved, tail);
    fs.truncateSync(file, cut);
    return { segment: name, quarantinedBytes: tail.length, savedAs: `quarantine/${path.basename(saved)}` };
  }

  // ---------- Checking (read-only) ----------

  /**
   * Checks every record, the manifest, the anchor and the witness. Changes NOTHING on disk.
   * Returns { ok, state: "ok" | "empty" | "failed" | "unverifiable", problem, records, head, anchor, behindByOne, partialTail }.
   */
  verify() {
    if (!this.key) {
      const key = this.loadKey();
      if (key.missing) return this.hasHistory() ? { ok: false, state: "unverifiable", problem: "The audit key is missing, so the existing log can't be checked.", records: 0 } : { ok: true, state: "empty", problem: null, records: 0, head: { seq: 0, mac: ZERO_MAC } };
      if (key.problem) return { ok: false, state: "unverifiable", problem: key.problem, records: 0 };
      this.key = key.key;
    }
    const fail = (problem, records = 0) => ({ ok: false, state: "failed", problem, records });
    const { manifest, problem: manifestProblem } = this.readManifest();
    if (manifestProblem) return fail(manifestProblem);

    // Which files must exist, and nothing else.
    const closed = manifest.segments.map((s) => s.name);
    const tombstoned = new Set(manifest.tombstones.map((t) => t.name));
    const current = segName(this.currentSegmentNumber(manifest));
    for (const name of closed) if (!fs.existsSync(path.join(this.dir, name))) return fail(`${name} is missing, and no tombstone records its removal (a deleted file, or a prune that wasn't recorded)`);
    for (const name of this.segmentFiles()) {
      if (name !== current && !closed.includes(name) && !tombstoned.has(name)) return fail(`${name} isn't part of the log (an extra or renamed file)`);
    }

    // The chain: tombstones first (their files are gone), then every file in order.
    let prevSeq = 0;
    let prevMac = ZERO_MAC;
    for (const t of manifest.tombstones) {
      if (t.firstSeq !== prevSeq + 1) return fail(`the pruned records don't line up (expected #${prevSeq + 1}, the tombstone for ${t.name} starts at #${t.firstSeq})`);
      prevSeq = t.lastSeq;
      prevMac = t.lastMac;
    }
    let records = 0;
    let headPrev = null;
    const macs = new Map(manifest.tombstones.map((t) => [t.lastSeq, t.lastMac]));
    const walk = (name, { mustBeComplete }) => {
      const buf = fs.readFileSync(path.join(this.dir, name));
      const text = buf.toString("utf8");
      const lines = text.split("\n");
      const tail = lines.pop(); // "" when the file ends with a newline
      if (tail && mustBeComplete) return { problem: `${name} ends with an incomplete line after it was closed` };
      let firstSeq = null;
      for (let i = 0; i < lines.length; i++) {
        const where = `line ${i + 1} of ${name}`;
        let record;
        try {
          record = JSON.parse(lines[i]);
        } catch {
          return { problem: `${where} isn't a valid record (it was edited or damaged)` };
        }
        const { mac, ...body } = record;
        if (typeof mac !== "string" || mac !== this.sign(canonical(body))) return { problem: `${where} was changed (its signature doesn't match)` };
        if (record.seq !== prevSeq + 1) {
          return { problem: record.seq > prevSeq + 1 ? `${where}: record #${prevSeq + 1} is missing before it (a record was deleted)` : `${where} is record #${record.seq} again (a record was inserted or duplicated)` };
        }
        if (record.prev !== prevMac) return { problem: `${where} doesn't follow the record before it (records were inserted, deleted or reordered)` };
        if (firstSeq === null) firstSeq = record.seq;
        headPrev = prevMac;
        prevSeq = record.seq;
        prevMac = record.mac;
        macs.set(record.seq, record.mac);
        records++;
      }
      return { buf, firstSeq, partialTail: Boolean(tail) };
    };
    for (const s of manifest.segments) {
      const r = walk(s.name, { mustBeComplete: true });
      if (r.problem) return fail(r.problem, records);
      if (sha256(r.buf) !== s.sha256) return fail(`${s.name} was changed after it was closed (its SHA-256 doesn't match the manifest)`, records);
      if (r.firstSeq !== s.firstSeq || prevSeq !== s.lastSeq || prevMac !== s.lastMac) return fail(`${s.name} doesn't match its manifest entry`, records);
    }
    let partialTail = false;
    if (fs.existsSync(path.join(this.dir, current))) {
      const r = walk(current, { mustBeComplete: false });
      if (r.problem) return fail(r.problem, records);
      partialTail = r.partialTail;
    }
    const head = { segment: current, seq: prevSeq, mac: prevMac };

    // The anchor: where the log ended last time.
    const { anchor, problem: anchorProblem } = this.readAnchor();
    if (anchorProblem) return fail(anchorProblem, records);
    let behindByOne = false;
    if (!anchor) {
      if (head.seq > 0) return fail("the anchor is missing, so a cut-off end couldn't be noticed", records);
    } else if (anchor.seq === head.seq && anchor.mac === head.mac) {
      // matches
    } else if (anchor.seq === head.seq - 1 && anchor.mac === headPrev) {
      behindByOne = true; // the one accepted crash case (see the header)
    } else if (anchor.seq > head.seq) {
      return fail(`the log ends at record #${head.seq}, but the anchor says #${anchor.seq}: records were cut off the end or the log was deleted`, records);
    } else {
      return fail(`the log doesn't match its anchor (record #${anchor.seq} is different): it was replaced or rewritten`, records);
    }

    // The witness you committed (optional): a rewrite before any witness line is caught, even by someone with the key.
    for (const w of this.readWitness()) {
      if (w.seq > head.seq) return fail(`your committed witness says record #${w.seq} existed (${w.time}), but the log ends at #${head.seq}`, records);
      if (macs.has(w.seq) && macs.get(w.seq) !== w.mac) return fail(`record #${w.seq} doesn't match the witness you committed (${w.time}): the history before it was rewritten`, records);
    }
    return { ok: true, state: head.seq ? "ok" : "empty", problem: null, records, head, anchor, behindByOne, partialTail };
  }

  readManifest() {
    if (!fs.existsSync(this.manifestFile)) return { manifest: { v: 1, segments: [], tombstones: [] } };
    try {
      const { mac, ...body } = JSON.parse(fs.readFileSync(this.manifestFile, "utf8"));
      if (mac !== this.sign(canonical(body))) return { manifest: null, problem: "manifest.json was changed (its signature doesn't match)" };
      return { manifest: body };
    } catch {
      return { manifest: null, problem: "manifest.json is damaged" };
    }
  }

  writeManifest(manifest) {
    const body = { v: 1, segments: manifest.segments, tombstones: manifest.tombstones };
    this.writeAtomic(this.manifestFile, `${JSON.stringify({ ...body, mac: this.sign(canonical(body)) }, null, 1)}\n`);
  }

  currentSegmentNumber(manifest) {
    const numbers = [...(manifest?.segments ?? []), ...(manifest?.tombstones ?? [])].map((s) => segNumber(s.name));
    return (numbers.length ? Math.max(...numbers) : 0) + 1;
  }

  readAnchor() {
    if (!fs.existsSync(this.anchorFile)) return { anchor: null };
    try {
      const { anchorMac, ...body } = JSON.parse(fs.readFileSync(this.anchorFile, "utf8"));
      if (anchorMac !== this.sign(canonical(body))) return { problem: "the anchor was changed (its signature doesn't match)" };
      return { anchor: body };
    } catch {
      return { problem: "the anchor file is damaged" };
    }
  }

  writeAnchor(head) {
    const body = { v: 1, dir: this.dir, segment: head.segment, seq: head.seq, mac: head.mac, time: this.now().toISOString() };
    this.writeAtomic(this.anchorFile, JSON.stringify({ ...body, anchorMac: this.sign(canonical(body)) }));
  }

  /** Write to a temp file, then rename: a reader sees the old file or the new one, never half of one. */
  writeAtomic(file, text) {
    const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
    fs.writeFileSync(tmp, text);
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (err) {
        // Windows: antivirus or another reader can hold the file for a moment.
        if (attempt >= 10 || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) {
          fs.rmSync(tmp, { force: true });
          throw err;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
  }

  readWitness() {
    if (!this.witnessFile || !fs.existsSync(this.witnessFile)) return [];
    let out = [];
    for (const line of fs.readFileSync(this.witnessFile, "utf8").split(/\r?\n/)) {
      if (/^\| \S+ \| reset \|/.test(line)) out = []; // a new chain started: older lines describe the old one
      const m = line.match(/^\| (\S+) \| (\d+) \| ([0-9a-f]{64}) \|$/);
      if (m) out.push({ time: m[1], seq: Number(m[2]), mac: m[3] });
    }
    return out;
  }

  // ---------- Recording ----------

  /**
   * Adds a record. Details are scrubbed (no secrets, home folder → ~). Returns a promise of the record,
   * or null when recording is paused (a failed check) or the write failed (reported through onError).
   * Records are written one at a time, in order (an in-process queue + a cross-process lock file).
   */
  record(type, details = {}) {
    if (this.paused || !this.key) return Promise.resolve(null);
    const safe = limitStrings(scrubDeep(details));
    const job = this.queue.then(() => this.withLock(() => this.append([{ type, details: safe }])));
    this.queue = job.catch(() => {});
    return job.then((records) => records.at(-1), (err) => {
      this.onError?.(err);
      return null;
    });
  }

  /** Waits until everything queued is on disk (Mentor.shutdown calls this). */
  flush() {
    return this.queue;
  }

  /**
   * One attempt at the cross-process lock (exclusive create). Returns { acquired, stale }.
   * A lock left by a crashed Kiritan (its process is gone, or it's very old) is removed and reported as stale.
   */
  tryLock() {
    try {
      fs.writeFileSync(this.lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx" });
      return { acquired: true, stale: this.foundStale ?? null };
    } catch (err) {
      // Windows: while another process is DELETING the lock file ("delete pending"), creating it again fails with
      // EPERM/EACCES/EBUSY, not EEXIST, for a moment. That's "busy, try again" (found in Step 5 under load; a real
      // permission problem still ends with the 5 s "stayed locked" error).
      if (["EPERM", "EACCES", "EBUSY"].includes(err.code)) return { acquired: false };
      if (err.code !== "EEXIST") throw err;
      const found = this.staleLock();
      if (found) {
        // Rename first: only one process can win the rename, so two don't both "clean up" (best effort).
        try {
          fs.renameSync(this.lockFile, `${this.lockFile}.stale-${process.pid}`);
          fs.rmSync(`${this.lockFile}.stale-${process.pid}`, { force: true });
          this.foundStale = found;
        } catch { /* another process handled it */ }
      }
      return { acquired: false };
    }
  }

  unlock() {
    this.foundStale = null;
    fs.rmSync(this.lockFile, { force: true });
  }

  /** For writing: waits (without blocking Kiritan) up to 5 s for another Kiritan to finish. */
  async withLock(fn) {
    const deadline = Date.now() + 5000;
    let lock;
    while (!(lock = this.tryLock()).acquired) {
      if (Date.now() > deadline) throw new Error("the audit log stayed locked by another Kiritan for 5 s");
      await sleep(15);
    }
    try {
      if (lock.stale && !this.paused) this.append([{ type: "lock.stale", details: lock.stale }]);
      return fn();
    } finally {
      this.unlock();
    }
  }

  /**
   * For open(): the same lock, taken synchronously. Repair, check and anchor-advance must not run while another
   * Kiritan is halfway through a write (it could look like a half-written line). Found while planning the tests.
   */
  withLockSync(fn) {
    const deadline = Date.now() + 5000;
    let lock;
    while (!(lock = this.tryLock()).acquired) {
      if (Date.now() > deadline) throw new Error("the audit log stayed locked by another Kiritan for 5 s");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
    try {
      return fn(lock.stale);
    } finally {
      this.unlock();
    }
  }

  /** A lock whose owner is gone (Kiritan crashed) or that is very old. Returns its details, or null. */
  staleLock() {
    try {
      const { pid, at } = JSON.parse(fs.readFileSync(this.lockFile, "utf8"));
      const age = Date.now() - at;
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch (err) {
        alive = err.code === "EPERM"; // EPERM = it exists but belongs to someone else
      }
      return !alive || age > this.lockStaleMs ? { pid, ageSeconds: Math.round(age / 1000) } : null;
    } catch {
      return null; // being written right now, or already gone
    }
  }

  /** The newest record on disk (another Kiritan may have written since we last looked). */
  readHead() {
    const { manifest, problem } = this.readManifest();
    if (problem) throw new Error(problem);
    const number = this.currentSegmentNumber(manifest);
    const name = segName(number);
    const file = path.join(this.dir, name);
    const lastClosed = manifest.segments.at(-1) ?? manifest.tombstones.at(-1) ?? null;
    if (!fs.existsSync(file)) {
      return { manifest, number, name, size: 0, seq: lastClosed?.lastSeq ?? 0, mac: lastClosed?.lastMac ?? ZERO_MAC, last: null, needsOpen: Boolean(lastClosed) };
    }
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, "r");
    try {
      const length = Math.min(size, 64 * 1024);
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, size - length);
      const lastLine = buf.toString("utf8").split("\n").filter(Boolean).at(-1);
      const last = lastLine ? JSON.parse(lastLine) : null;
      return { manifest, number, name, size, seq: last?.seq ?? lastClosed?.lastSeq ?? 0, mac: last?.mac ?? lastClosed?.lastMac ?? ZERO_MAC, last, needsOpen: !last && Boolean(lastClosed) };
    } finally {
      fs.closeSync(fd);
    }
  }

  makeRecord(seq, type, details, prev) {
    const body = JSON.parse(JSON.stringify({ v: 1, seq, time: this.now().toISOString(), type, details: details ?? {}, prev }));
    return { ...body, mac: this.sign(canonical(body)) };
  }

  writeRecord(name, record) {
    const fd = fs.openSync(path.join(this.dir, name), "a");
    try {
      fs.writeSync(fd, `${JSON.stringify(record)}\n`); // ONE write per record, then fsync
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Appends records (inside the lock). Rotates at maxSegmentBytes. Returns the records written. */
  append(entries) {
    let head = this.readHead();
    // Finish a rotation that a crash interrupted: the file ends with rotate.close but isn't closed in the manifest...
    if (head.last?.type === "rotate.close") {
      this.closeSegment(head);
      head = this.readHead();
    }
    // ...or the manifest closed it but the next file was never started.
    if (head.needsOpen) head = this.openSegment(head);
    const written = [];
    for (const { type, details } of entries) {
      if (head.size >= this.maxSegmentBytes) {
        const close = this.makeRecord(head.seq + 1, "rotate.close", { next: segName(head.number + 1) }, head.mac);
        this.writeRecord(head.name, close);
        this.closeSegment({ ...head, seq: close.seq, mac: close.mac, last: close });
        head = this.openSegment(this.readHead());
      }
      const record = this.makeRecord(head.seq + 1, type, details, head.mac);
      this.writeRecord(head.name, record);
      head = { ...head, seq: record.seq, mac: record.mac, size: head.size + Buffer.byteLength(`${JSON.stringify(record)}\n`), last: record };
      this.hooks.beforeAnchor?.(record);
      this.writeAnchor({ segment: head.name, seq: head.seq, mac: head.mac });
      written.push(record);
    }
    return written;
  }

  /** Rotation step 2: the closed file goes into the signed manifest with its SHA-256. */
  closeSegment(head) {
    const file = path.join(this.dir, head.name);
    const buf = fs.readFileSync(file);
    const first = JSON.parse(buf.toString("utf8").split("\n")[0]);
    const manifest = head.manifest;
    manifest.segments.push({ name: head.name, firstSeq: first.seq, lastSeq: head.last.seq, lastMac: head.last.mac, sha256: sha256(buf), closedAt: head.last.time });
    this.writeManifest(manifest);
  }

  /** Rotation step 3: the next file starts with rotate.open, chained to the closed file's last record. */
  openSegment(head) {
    const previous = head.manifest.segments.at(-1);
    const open = this.makeRecord(head.seq + 1, "rotate.open", { previous: previous?.name ?? null, previousSha256: previous?.sha256 ?? null }, head.mac);
    this.writeRecord(head.name, open);
    this.writeAnchor({ segment: head.name, seq: open.seq, mac: open.mac });
    return { ...head, seq: open.seq, mac: open.mac, size: Buffer.byteLength(`${JSON.stringify(open)}\n`), last: open, needsOpen: false };
  }

  // ---------- Retention: 12 months, and every prune is recorded first ----------

  /** Closed files whose last record is older than retentionDays: record → tombstone → delete. */
  pruneOld() {
    const cutoff = this.now().getTime() - this.retentionDays * DAY_MS;
    for (;;) {
      const { manifest } = this.readManifest();
      const oldest = manifest?.segments[0];
      if (!oldest || new Date(oldest.closedAt).getTime() >= cutoff) return;
      const { name, firstSeq, lastSeq, lastMac, sha256: hash } = oldest;
      this.append([{ type: "retention.pruned", details: { segment: name, firstSeq, lastSeq, lastMac, sha256: hash, reason: `older than ${this.retentionDays} days` } }]);
      const after = this.readManifest().manifest;
      after.segments = after.segments.filter((s) => s.name !== name);
      after.tombstones.push({ name, firstSeq, lastSeq, lastMac, sha256: hash, prunedAt: this.now().toISOString() });
      this.writeManifest(after);
      fs.rmSync(path.join(this.dir, name), { force: true });
    }
  }

  /** A crash between the tombstone and the delete leaves the old file behind: finish the delete. */
  cleanupTombstoned() {
    const { manifest } = this.readManifest();
    for (const t of manifest?.tombstones ?? []) fs.rmSync(path.join(this.dir, t.name), { force: true });
  }

  // ---------- Explicit actions (never automatic) ----------

  /**
   * After a FAILED or UNVERIFIABLE check, and only with a reason: the broken files are kept in audit/broken-<time>/,
   * a broken key is kept as audit.key.broken-<time>, and a new chain starts with an audit.reset record saying why.
   */
  async reset({ reason }) {
    if (!String(reason ?? "").trim()) throw new Error("A reset needs a reason (it's written into the new chain): --reason \"what happened\"");
    const before = this.verify();
    if (before.ok) throw new Error("The audit log checks out, so there's nothing to reset.");
    this.paused = true; // no stale-lock record into the broken chain while resetting
    return this.withLock(() => {
      const stamp = this.now().toISOString().replace(/[:.]/g, "-");
      const brokenDir = path.join(this.dir, `broken-${stamp}`);
      fs.mkdirSync(brokenDir, { recursive: true });
      const moved = [];
      for (const name of [...this.segmentFiles(), "manifest.json"]) {
        if (!fs.existsSync(path.join(this.dir, name))) continue;
        fs.renameSync(path.join(this.dir, name), path.join(brokenDir, name));
        moved.push(name);
      }
      let previousAnchor = null;
      if (fs.existsSync(this.anchorFile)) {
        try {
          const { seq, mac } = JSON.parse(fs.readFileSync(this.anchorFile, "utf8"));
          previousAnchor = { seq, mac };
        } catch { /* damaged: nothing to keep */ }
        fs.renameSync(this.anchorFile, path.join(brokenDir, "anchor.json"));
      }
      const key = this.loadKey();
      if (!key.key) {
        if (!key.missing) fs.renameSync(this.keyFile, `${this.keyFile}.broken-${stamp}`);
        this.createKey();
      }
      this.key = this.loadKey().key;
      if (!this.key) throw new Error("The new audit key couldn't be read.");
      this.paused = false;
      const [record] = this.append([{ type: "audit.reset", details: limitStrings(scrubDeep({ reason, problem: before.problem, keptIn: `broken-${stamp}`, moved, previousAnchor })) }]);
      // The witness (if any) gets a visible marker: older lines belong to the old chain. Committing it shows the reset in Git.
      if (this.witnessFile && fs.existsSync(this.witnessFile)) fs.appendFileSync(this.witnessFile, `| ${this.now().toISOString()} | reset | (a new audit chain started: ${scrubText(String(reason)).replace(/\|/g, "/").slice(0, 120)}) |\n`);
      this.setStatus("ok", "A new chain started (audit.reset recorded)", { records: 1, head: { seq: record.seq, mac: record.mac } });
      return record;
    });
  }

  /** npm run audit:anchor: appends the current head to the witness file (you commit it). */
  writeWitness() {
    if (!this.witnessFile) throw new Error("No witness file is set for this log.");
    const result = this.verify();
    if (!result.ok) throw new Error(`The audit check failed (${result.problem}), so there's no trustworthy head to witness.`);
    if (!result.head.seq) throw new Error("The audit log is empty: nothing to witness yet.");
    if (!fs.existsSync(this.witnessFile)) {
      fs.writeFileSync(this.witnessFile, [
        "# Audit witness",
        "",
        "Each line is the newest audit record at that moment (`npm run audit:anchor`). Commit this file.",
        "If anyone later rewrites the audit history before a line, `npm run audit:verify` fails, even with the key.",
        "The MAC reveals nothing about the key or the records.",
        "",
        "| Time | Record | MAC |",
        "|---|---|---|",
        "",
      ].join("\n"));
    }
    fs.appendFileSync(this.witnessFile, `| ${this.now().toISOString()} | ${result.head.seq} | ${result.head.mac} |\n`);
    return result.head;
  }

  /** npm run audit:acl: puts the restrictive permissions back (an explicit action, never automatic). */
  reapplyAcl() {
    if (!this.acl?.available) throw new Error("Windows permissions aren't available here.");
    fs.mkdirSync(this.secureDir, { recursive: true });
    this.acl.restrict(this.secureDir, this.acl.currentSid());
    for (const file of [this.keyFile, this.anchorFile]) {
      // Explicit extra entries on a file (like Everyone) are removed; the file then inherits from the folder again.
      if (fs.existsSync(file)) execFileSync(path.join(SYSTEM32, "icacls.exe"), [file, "/reset"], { windowsHide: true, stdio: "pipe" });
    }
    return this.prepareSecureDir();
  }
}
