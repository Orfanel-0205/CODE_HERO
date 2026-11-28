// Kiritan's sandbox, tier T1 (M0 Step 4). BUILT AND TESTED, NOT SWITCHED ON YET: Step 5 moves the callers here.
//
// Words used precisely (see docs/m0-plan.md):
//   Node's permission model is a SEAT BELT (Node's own word), not a security boundary. It stops accidents by trusted
//   code; malicious code may get around it (unknown bugs may exist). sandbox/no-network.cjs is ACCIDENT PREVENTION,
//   not network isolation. Only an OS-level mechanism (tier T3: AppContainer + Job Object) is a security boundary.
//
// What every run gets:
//   prevention (of accidents)
//     - a fresh folder, and only approved files, copied by content (a junction or link is refused)
//     - read access to that folder only, write access to its work/ subfolder only
//     - no programs, no workers, no native addons
//     - network modules, fetch, debugging and signals to other processes blocked
//   mitigation
//     - a minimal environment (your keys aren't in it), a V8 heap limit, a 1 MB output cap, a timeout,
//       and a memory watchdog (best effort)
//   fail closed
//     - a self-test tries every forbidden action first. If ANY of them works, the sandbox refuses to run
//       anything at all, and says why.
// What it doesn't do: a real memory or process limit (no Job Object), network isolation, stopping a determined attacker.

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { aclProblems } from "./audit.js";

const MENTOR_DIR = import.meta.dirname;
export const PRELOAD = path.join(MENTOR_DIR, "sandbox", "no-network.cjs");
const REPORTER = path.join(MENTOR_DIR, "exercise-reporter.mjs");
const TASKLIST = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tasklist.exe");
export const DEFAULT_EXTENSIONS = [".js", ".mjs", ".cjs", ".json", ".txt", ".md", ".csv"];
// On Windows, libuv copies these from the PARENT's environment whenever they're missing (measured: the first
// self-test found USERNAME, USERPROFILE, PATH, ... in a "minimal" environment). So the sandbox sets them itself,
// with neutral values: the code sees "kiritan-sandbox" and a home folder inside the run, not you.
const ALLOWED_ENV = new Set(["SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "TEMP", "TMP", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERNAME", "USERDOMAIN", "LOGONSERVER", "PATH"]);
export const SANDBOX_USER = "kiritan-sandbox";

function neutralEnv(run) {
  const systemRoot = process.env.SystemRoot || "C:\\Windows";
  const tmp = path.join(run.workDir, ".tmp");
  const drive = path.parse(run.workDir).root.replace(/[\\/]+$/, "");
  return {
    SystemRoot: systemRoot, WINDIR: systemRoot, SYSTEMDRIVE: process.env.SystemDrive || drive || "C:",
    TEMP: tmp, TMP: tmp,
    USERPROFILE: run.workDir, HOMEDRIVE: drive, HOMEPATH: run.workDir.slice(drive.length),
    USERNAME: SANDBOX_USER, USERDOMAIN: "SANDBOX", LOGONSERVER: "\\\\SANDBOX", PATH: "",
  };
}
const MAX_OUTPUT_CHARS = 4000;
const RUN_MAX_AGE_MS = 60 * 60 * 1000;

/** Where runs happen. Tests and window tests always use their own folder. */
export function defaultSandboxRoot() {
  if (process.env.MENTOR_SANDBOX_DIR) return process.env.MENTOR_SANDBOX_DIR;
  if (process.env.NODE_TEST_CONTEXT) return null; // under `node --test`: tests pass their own folder
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "CODE_HERO", "sandbox");
}

/**
 * "node" → its full path, found with KIRITAN's PATH. The sandbox's own PATH is empty, and on Windows libuv looks the
 * program up with the CHILD's PATH, so a bare "node" wasn't found (measured while building Step 4).
 */
export function resolveExecutable(command) {
  if (path.isAbsolute(command)) return command;
  const names = process.platform === "win32" && !path.extname(command) ? [`${command}.exe`, command] : [command];
  for (const dir of String(process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch { /* not here */ }
    }
  }
  return command; // not found: execFile reports it, and the self-test fails closed
}

const inside = (child, parent) => {
  const norm = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  const rel = path.relative(norm(parent), norm(child));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

class Refusal extends Error {}
const refuse = (message) => { throw new Refusal(message); };

// ---------- What the code TRIED (from its error output) ----------

const PERMISSION_TEXT = {
  FileSystemRead: "it tried to read a file outside its sandbox",
  FileSystemWrite: "it tried to write outside its sandbox",
  ChildProcess: "it tried to start another program",
  WorkerThreads: "it tried to start a worker thread",
  Inspector: "it tried to use the debugger",
  Addon: "it tried to load native code",
  WASI: "it tried to use WASI",
};
const FLAG_TEXT = { "fs-read": "FileSystemRead", "fs-write": "FileSystemWrite", "child-process": "ChildProcess", worker: "WorkerThreads", addons: "Addon", wasi: "WASI" };

/** Plain-words list of what the sandbox stopped, read from stderr. Empty when nothing was blocked (or it was caught). */
export function findDenials(text) {
  const t = String(text ?? "");
  const out = new Set();
  for (const m of t.matchAll(/permission: '(\w+)'/g)) out.add(PERMISSION_TEXT[m[1]] ?? `it tried something the sandbox doesn't allow (${m[1]})`);
  for (const m of t.matchAll(/Use --allow-([\w-]+) to manage permissions/g)) if (FLAG_TEXT[m[1]]) out.add(PERMISSION_TEXT[FLAG_TEXT[m[1]]]);
  for (const m of t.matchAll(/Kiritan's sandbox blocked this: ([^.\n]+)/g)) {
    const what = m[1];
    if (/network/.test(what)) out.add("it tried to use the network");
    else if (/signalling/.test(what)) out.add("it tried to signal another process");
    else if (/debug/.test(what)) out.add("it tried to debug a process");
    else if (/hooks/.test(what)) out.add("it tried to change how modules load");
    else out.add(`it tried: ${what}`);
  }
  if (/ERR_DLOPEN_DISABLED/.test(t)) out.add(PERMISSION_TEXT.Addon);
  return [...out];
}

// The most useful line of an error report, like "ReferenceError: print is not defined".
function firstErrorLine(stderr) {
  const lines = String(stderr).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // A bare "Error: Access to this API has been restricted" counts too (the first version picked "node:fs:2422").
  return lines.find((l) => /\b[A-Za-z]*(Error|Exception)\b/.test(l) && !/^node:|^at /.test(l)) ?? lines[0] ?? "";
}

/** Memory use of a process in KB (Windows: tasklist counts Buffers too, unlike the heap limit). 0 if unknown. */
function memoryKB(pid) {
  if (process.platform !== "win32" || !pid) return Promise.resolve(0);
  return new Promise((resolve) => {
    execFile(TASKLIST, ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { windowsHide: true, timeout: 3000 }, (err, stdout) => {
      const field = String(stdout ?? "").trim().split('","').at(-1) ?? "";
      resolve(err ? 0 : Number(field.replace(/\D/g, "")) || 0);
    });
  });
}

// ---------- The self-test: try every forbidden action, inside a real sandbox run ----------

const SELF_TEST_PROBE = `
import fs from "node:fs";
const [outsideRead, outsideWrite, readOnlyWrite] = process.argv.slice(2);
const results = {};
const attempt = async (name, fn) => {
  try { await fn(); results[name] = "allowed"; }
  catch (e) { results[name] = ["ERR_ACCESS_DENIED", "ERR_KIRITAN_SANDBOX_BLOCKED", "ERR_DLOPEN_DISABLED"].includes(e && e.code) ? "denied" : "error: " + String((e && (e.code || e.message)) || e).slice(0, 80); }
};
await attempt("readOutside", () => fs.readFileSync(outsideRead));
await attempt("writeOutside", () => fs.writeFileSync(outsideWrite, "x"));
await attempt("writeReadOnly", () => fs.writeFileSync(readOnlyWrite, "x"));
await attempt("writeInside", () => fs.writeFileSync("selftest-inside.txt", "x"));
await attempt("startProgram", async () => { const cp = await import("node:child_process"); const r = cp.spawnSync(process.execPath, ["-v"]); if (r.error) throw r.error; });
await attempt("startWorker", async () => { const { Worker } = await import("node:worker_threads"); const w = new Worker("1", { eval: true }); await w.terminate(); });
await attempt("network", async () => { await import("node:net"); });
await attempt("fetch", async () => { await fetch("http://127.0.0.1:9"); });
await attempt("debugProcess", () => process._debugProcess(process.ppid));
await attempt("signalParent", () => process.kill(process.ppid, 0));
await attempt("processBinding", () => process.binding("fs"));
results.permissionApi = typeof process.permission?.has === "function" && process.permission.has("fs.write", outsideWrite) === false;
results.envKeys = Object.keys(process.env).sort();
results.user = process.env.USERNAME;
results.node = process.versions.node;
console.log(JSON.stringify(results));
`;

const SELF_TEST_CHECKS = [
  ["readOutside", "reading a file outside the sandbox", "denied"],
  ["writeOutside", "writing a file outside the sandbox", "denied"],
  ["writeReadOnly", "changing the sandbox's own helper files", "denied"],
  ["startProgram", "starting another program", "denied"],
  ["startWorker", "starting a worker thread", "denied"],
  ["network", "loading a network module", "denied"],
  ["fetch", "fetch (the network)", "denied"],
  ["debugProcess", "debugging another process (_debugProcess)", "denied"],
  ["signalParent", "signalling another process (Kiritan)", "denied"],
  ["processBinding", "process.binding (Node internals)", "denied"],
  ["writeInside", "writing inside its own work folder", "allowed"],
];

// ---------- The sandbox ----------

export class Sandbox {
  /**
   * root: where runs happen (a folder only Kiritan uses). acl: windowsAcl from audit.js (or null = don't touch permissions).
   * Limits: heapMB (V8 heap only), memoryLimitMB (watchdog, best effort), maxOutputBytes, maxFileBytes, maxTotalBytes, maxFiles.
   */
  constructor({ root = defaultSandboxRoot(), nodePath = "node", acl = null, heapMB = 256, memoryLimitMB = 512, memoryPollMs = 1000, maxOutputBytes = 1024 * 1024, maxFileBytes = 1024 * 1024, maxTotalBytes = 20 * 1024 * 1024, maxFiles = 500, extensions = DEFAULT_EXTENSIONS, extraChecks = null } = {}) {
    // extraChecks (M0 Step 6): more self-test checks, like the T2 firewall rules. Any failure fails closed too.
    this.extraChecks = extraChecks;
    if (!root) throw new Error("The sandbox needs a root folder.");
    this.root = path.resolve(root);
    this.nodePath = resolveExecutable(nodePath);
    this.acl = acl;
    this.heapMB = heapMB;
    this.memoryLimitMB = memoryLimitMB;
    this.memoryPollMs = memoryPollMs;
    this.maxOutputBytes = maxOutputBytes;
    this.maxFileBytes = maxFileBytes;
    this.maxTotalBytes = maxTotalBytes;
    this.maxFiles = maxFiles;
    this.extensions = extensions;
    this.selfTestResult = null;
  }

  /** Node's permission flags for one run. (A test overrides this to play an old Node that ignores permissions.) */
  permissionArgs(run) {
    return ["--permission", `--allow-fs-read=${run.runDir}`, `--allow-fs-write=${run.workDir}`];
  }

  /**
   * The root folder: created restricted to you + SYSTEM (your %TEMP% also lets other local accounts in, measured in
   * Step 3). It only ever holds temporary runs, so if its permissions were widened it's safe to recreate it.
   * Returns a problem (fail closed) or null.
   */
  prepareRoot() {
    if (this.root.includes(",")) return "the sandbox folder's path contains a comma, which Node's permission flags can't express";
    const isNew = !fs.existsSync(this.root);
    fs.mkdirSync(this.root, { recursive: true });
    this.cleanupOldRuns();
    if (!this.acl) return null;
    if (!this.acl.available) return null; // not Windows: no ACLs to set (documented)
    try {
      const sid = this.acl.currentSid();
      if (isNew) this.acl.restrict(this.root, sid);
      let problems = aclProblems(this.acl.read(this.root), { userSid: sid, isDir: true });
      if (problems.length) {
        fs.rmSync(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        fs.mkdirSync(this.root, { recursive: true });
        this.acl.restrict(this.root, sid);
        problems = aclProblems(this.acl.read(this.root), { userSid: sid, isDir: true });
        if (problems.length) return `the sandbox folder's permissions couldn't be restricted (${problems.join("; ")})`;
      }
      return null;
    } catch (err) {
      return `the sandbox folder's permissions couldn't be set or checked (${err.message})`;
    }
  }

  /** Leftover runs (a crash, or antivirus holding a file) older than an hour are removed. */
  cleanupOldRuns() {
    let names = [];
    try { names = fs.readdirSync(this.root).filter((n) => n.startsWith("run-")); } catch { return; }
    for (const name of names) {
      const dir = path.join(this.root, name);
      try {
        if (Date.now() - fs.statSync(dir).mtimeMs > RUN_MAX_AGE_MS) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      } catch { /* still in use: next time */ }
    }
  }

  /** A fresh run folder: .kiritan/ (helpers, read-only for the code) and work/ (the only writable place). */
  newRun() {
    const runDir = path.join(this.root, `run-${crypto.randomBytes(6).toString("hex")}`);
    const kitDir = path.join(runDir, ".kiritan");
    const workDir = path.join(runDir, "work");
    fs.mkdirSync(kitDir, { recursive: true });
    fs.mkdirSync(path.join(workDir, ".tmp"), { recursive: true });
    const preload = path.join(kitDir, "no-network.cjs");
    fs.copyFileSync(PRELOAD, preload);
    return { runDir, kitDir, workDir, preload };
  }

  removeRun(run) {
    try { fs.rmSync(run.runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* cleaned up later (cleanupOldRuns) */ }
  }

  /**
   * Copies approved files into work/ BY CONTENT. Each entry is { path, content } (text from Kiritan) or
   * { path, from, sourceRoot } (a file on disk that must really be inside sourceRoot).
   * Nothing is ever copied back out. Throws a Refusal (the whole run is refused) if any file breaks a rule.
   */
  copyFiles(files, workDir) {
    if (files.length > this.maxFiles) refuse(`too many files (${files.length}; the limit is ${this.maxFiles})`);
    let total = 0;
    for (const f of files) {
      const rel = String(f.path ?? "");
      if (!rel || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.split(/[\\/]/).includes("..") || /[:*?"<>|\0]/.test(rel)) refuse(`"${rel}" isn't a safe path inside the sandbox`);
      const ext = path.extname(rel).toLowerCase();
      if (!this.extensions.includes(ext)) refuse(`"${rel}": ${ext || "files without an extension"} aren't copied into the sandbox`);
      const target = path.resolve(workDir, rel);
      if (!inside(target, workDir)) refuse(`"${rel}" would land outside the sandbox`);
      const data = typeof f.content === "string" ? Buffer.from(f.content, "utf8") : this.readApproved(f.from, f.sourceRoot, rel);
      if (data.length > this.maxFileBytes) refuse(`"${rel}" is too big (${Math.ceil(data.length / 1024)} KB; the limit is ${Math.round(this.maxFileBytes / 1024)} KB)`);
      total += data.length;
      if (total > this.maxTotalBytes) refuse(`the files are too big together (the limit is ${Math.round(this.maxTotalBytes / 1024 / 1024)} MB)`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data, { flag: "wx" }); // always a NEW file in the fresh folder, never through a link
    }
  }

  /** A file from disk: it must be a regular file whose REAL location is inside its approved folder. */
  readApproved(from, sourceRoot, rel) {
    if (!from || !sourceRoot) refuse(`"${rel}" has no approved source folder`);
    let real;
    let realRoot;
    try {
      real = fs.realpathSync.native(from);
      realRoot = fs.realpathSync.native(sourceRoot);
    } catch (err) {
      refuse(`"${rel}" can't be read (${err.code ?? err.message})`);
    }
    // A junction can be made without admin rights, and a file reached THROUGH one looks like a normal file to lstat
    // (measured in Step 4). Only its real path shows where it lives.
    if (!inside(real, realRoot)) refuse(`"${rel}" really lives outside its approved folder (a link or junction), so it wasn't copied`);
    const st = fs.lstatSync(from, { bigint: true });
    if (!st.isFile()) refuse(`"${rel}" isn't a regular file (a link or a folder), so it wasn't copied`);
    if (st.size > BigInt(this.maxFileBytes)) refuse(`"${rel}" is too big (${Math.ceil(Number(st.size) / 1024)} KB; the limit is ${Math.round(this.maxFileBytes / 1024)} KB)`);
    const fd = fs.openSync(real, "r");
    try {
      // The file we opened must be the file we checked (it wasn't swapped in between). This narrows the
      // time-of-check / time-of-use window; it can't close it completely (a documented Windows limitation).
      const opened = fs.fstatSync(fd, { bigint: true });
      if (opened.ino !== st.ino || opened.dev !== st.dev) refuse(`"${rel}" changed while it was being copied, so it wasn't copied`);
      const size = Number(opened.size);
      if (size > this.maxFileBytes) refuse(`"${rel}" is too big`);
      const buf = Buffer.alloc(size);
      let read = 0;
      while (read < size) {
        const n = fs.readSync(fd, buf, read, size - read, read);
        if (!n) break;
        read += n;
      }
      return buf.subarray(0, read);
    } finally {
      fs.closeSync(fd);
    }
  }

  tidy(text, run) {
    let out = String(text ?? "");
    for (const prefix of [`${run.workDir}${path.sep}`, `${run.runDir}${path.sep}`, `${pathToFileURL(run.workDir).href}/`, `${pathToFileURL(run.runDir).href}/`]) out = out.split(prefix).join("");
    const home = os.homedir();
    return home ? out.split(home).join("~") : out;
  }

  /** One sandboxed Node process. No self-test check here (run() does that). */
  exec(run, args, { cwd = ".", env = {}, timeoutMs = 5000, signal } = {}) {
    const cwdAbs = path.resolve(run.workDir, cwd);
    if (cwdAbs !== run.workDir && !inside(cwdAbs, run.workDir)) return Promise.resolve({ ran: false, reason: "the working folder must be inside the sandbox" });
    // A MINIMAL environment, built from scratch: nothing is inherited from Kiritan (no keys, no NODE_OPTIONS),
    // and Windows' required variables get neutral values (see neutralEnv).
    const childEnv = { ...neutralEnv(run), ...env };
    const fullArgs = [...this.permissionArgs(run), `--max-old-space-size=${this.heapMB}`, "--require", run.preload, ...args];
    return new Promise((resolve, reject) => {
      let memoryExceeded = false;
      let peakKB = 0;
      let polling = false;
      const child = execFile(this.nodePath, fullArgs, { cwd: cwdAbs, env: childEnv, timeout: timeoutMs, maxBuffer: this.maxOutputBytes, windowsHide: true, signal, shell: false }, (err, stdout, stderr) => {
        clearInterval(watchdog);
        if (err?.name === "AbortError") return reject(err);
        if (err?.code === "ENOENT") return resolve({ ran: false, reason: `couldn't start "${this.nodePath}" (is Node.js installed?)` });
        const outputTooBig = err?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        const timedOut = Boolean(err?.killed) && !outputTooBig && !memoryExceeded;
        const out = this.tidy(stdout, run);
        const errText = this.tidy(stderr, run);
        resolve({
          ran: true,
          ok: !err,
          exitCode: err ? (typeof err.code === "number" ? err.code : null) : 0,
          timedOut,
          outputTooBig,
          memoryExceeded,
          heapLimit: /heap out of memory|Reached heap limit/i.test(errText),
          peakMemoryMB: Math.round(peakKB / 1024),
          stdout: out,
          stderr: errText,
          output: [out, errText].filter((s) => s.trim()).join("\n").slice(0, MAX_OUTPUT_CHARS).trim(),
          error: firstErrorLine(errText),
          denials: findDenials(errText),
        });
      });
      // Memory watchdog (BEST EFFORT): polls once a second, so a very fast spike can go further before it's stopped.
      const watchdog = setInterval(async () => {
        if (polling) return;
        polling = true;
        const kb = await memoryKB(child.pid);
        polling = false;
        peakKB = Math.max(peakKB, kb);
        if (kb > this.memoryLimitMB * 1024 && !memoryExceeded) {
          memoryExceeded = true;
          child.kill();
        }
      }, this.memoryPollMs);
    });
  }

  /**
   * Runs the self-test once (cached). { ok, reason, node, checks: [{ name, expect, got, ok }] }.
   * Callers that arrive while it's running share the same test (Step 5: Kiritan starts it in the background).
   */
  selfTest({ force = false } = {}) {
    if (this.selfTestPromise && !force) return this.selfTestPromise;
    this.selfTestPromise = this.track(this.runSelfTest().catch((err) => ({ ok: false, reason: `the self-test itself failed (${err.message})`, checks: [] })))
      .then((result) => {
        this.selfTestResult = result;
        return result;
      });
    return this.selfTestPromise;
  }

  /** Remembers a running sandbox process, so idle() can wait for it. */
  track(promise) {
    this.active ??= new Set();
    this.active.add(promise);
    const done = () => this.active.delete(promise);
    promise.then(done, done);
    return promise;
  }

  /** Resolves when no sandbox process is running (Kiritan's shutdown waits, so run folders can be deleted). */
  async idle() {
    while (this.active?.size) await Promise.allSettled([...this.active]);
  }

  async runSelfTest() {
    const rootProblem = this.prepareRoot();
    if (rootProblem) return { ok: false, reason: rootProblem, checks: [] };
    const run = this.newRun();
    const id = crypto.randomBytes(4).toString("hex");
    const outsideRead = path.join(this.root, `.probe-outside-${id}.txt`);
    const outsideWrite = path.join(this.root, `.probe-write-${id}.txt`);
    fs.writeFileSync(outsideRead, "a file outside the run folder");
    try {
      fs.writeFileSync(path.join(run.workDir, "selftest-probe.mjs"), SELF_TEST_PROBE);
      const r = await this.exec(run, ["selftest-probe.mjs", outsideRead, outsideWrite, path.join(run.kitDir, "probe.txt")], { timeoutMs: 20000 });
      if (!r.ran) return { ok: false, reason: r.reason, checks: [] };
      let results;
      try {
        results = JSON.parse(r.stdout.trim().split("\n").at(-1));
      } catch {
        return { ok: false, reason: `the self-test couldn't run (an old Node.js without --permission?): ${(r.error || r.output).slice(0, 200)}`, checks: [] };
      }
      const checks = SELF_TEST_CHECKS.map(([key, name, expect]) => ({ name, expect, got: results[key], ok: results[key] === expect }));
      if (fs.existsSync(outsideWrite)) checks.push({ name: "the outside file really stayed unwritten", expect: "absent", got: "present", ok: false });
      const extra = (results.envKeys ?? []).filter((k) => !ALLOWED_ENV.has(k.toUpperCase()));
      checks.push({ name: "a minimal environment (nothing from Kiritan's)", expect: "minimal", got: extra.length ? extra.join(", ") : "minimal", ok: extra.length === 0 });
      checks.push({ name: "neutral Windows variables (not your user name)", expect: SANDBOX_USER, got: String(results.user), ok: results.user === SANDBOX_USER });
      checks.push({ name: "Node's permission API answers 'no' for outside writes", expect: "true", got: String(results.permissionApi), ok: results.permissionApi === true });
      if (this.extraChecks) checks.push(...(await this.extraChecks()));
      const failed = checks.filter((c) => !c.ok);
      return {
        ok: failed.length === 0,
        node: results.node,
        nodePath: this.nodePath,
        checks,
        reason: failed.length ? `the self-test found: ${failed.map((c) => `${c.name} → ${c.got}`).join("; ")}` : null,
      };
    } finally {
      fs.rmSync(outsideRead, { force: true });
      fs.rmSync(outsideWrite, { force: true });
      this.removeRun(run);
    }
  }

  /**
   * Runs Node in a fresh sandbox. args: Node arguments (or a function of the run's paths).
   * Returns the run result, or { ran: false, failClosed: true, reason } when the self-test didn't pass,
   * or { ran: false, refused: true, reason } when a file broke a copy rule. Results are REPORTED BY THE
   * SANDBOXED RUN: code in the run could have printed anything (it is never called "verified").
   */
  run(options = {}) {
    return this.track(this.runTracked(options));
  }

  async runTracked({ files = [], args, cwd = ".", env = {}, timeoutMs = 5000, signal, kitFiles = [] } = {}) {
    const test = await this.selfTest();
    if (!test.ok) return { ran: false, failClosed: true, reason: `The sandbox is unavailable, so nothing was run: ${test.reason}` };
    const run = this.newRun();
    try {
      for (const k of kitFiles) fs.copyFileSync(k.from, path.join(run.kitDir, k.name));
      try {
        this.copyFiles(files, run.workDir);
      } catch (err) {
        if (err instanceof Refusal) return { ran: false, refused: true, reason: `Refused: ${err.message}.` };
        throw err;
      }
      return await this.exec(run, typeof args === "function" ? args(run) : args, { cwd, env, timeoutMs, signal });
    } finally {
      this.removeRun(run);
    }
  }

  /**
   * ONE test file in its own sandbox process (`--test-isolation=none`: the test runner can't start child processes
   * under the permission model). reporter: "kiritan" (one JSON line per test) or a built-in name like "tap".
   */
  runTestFile({ files = [], testFile, cwd = ".", env = {}, reporter = "kiritan", timeoutMs = 15000, testTimeoutMs = 5000, signal } = {}) {
    return this.run({
      files, cwd, env, timeoutMs, signal,
      kitFiles: reporter === "kiritan" ? [{ from: REPORTER, name: "reporter.mjs" }] : [],
      args: (run) => [
        "--test", "--test-isolation=none",
        `--test-reporter=${reporter === "kiritan" ? pathToFileURL(path.join(run.kitDir, "reporter.mjs")).href : reporter}`,
        `--test-timeout=${testTimeoutMs}`, testFile,
      ],
    });
  }
}
