// Starts the real Kiritan window and controls it through the Chrome DevTools Protocol (built into Electron).
// Used by the end-to-end tests. Nothing here is part of the app itself.

import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { insideTempFolder, UNSAFE_TEST_PROFILE_EXIT } from "../../app/paths.js";

export const MENTOR = path.resolve(import.meta.dirname, "..", "..");
export const ROOT = path.resolve(MENTOR, "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The variables that decide where the window app WRITES (app/paths.js checks the same list).
export const WRITE_PATH_KEYS = ["MENTOR_CACHE_DIR", "MENTOR_WINDOW_FILE", "MENTOR_SESSION_DATA_DIR", "MENTOR_LOG_DIR", "MENTOR_SECURE_DIR", "MENTOR_SANDBOX_DIR"];

/**
 * The test profile for one window launch: every file the app writes goes under `logDir` (a fresh temp folder).
 *   MENTOR_ENV_FILE="" means "no Groq key": window tests never use your real key or quota unless a test asks.
 *   MENTOR_SECURE_DIR: their own audit key and anchor, never your real ones (M0 Step 3).
 *   MENTOR_SANDBOX_DIR: their own sandbox folder too (M0 Step 5).
 *   MENTOR_WINDOW_FILE + MENTOR_SESSION_DATA_DIR: their own window size and web storage (localStorage), so your
 *     personal window settings never change a result and are never overwritten (M1 Step 0, finding 5).
 *   MENTOR_CACHE_DIR: their own settings.json (speech speed), portrait cache and engine pid file (M2 isolation fix;
 *     before it, the voice suite wrote your real mentor/cache/settings.json).
 *   MENTOR_TEST_ROOT: the app refuses to start if any file it writes would land outside these folders.
 * A test may pass its own paths (its own temp folders); each must be inside the system temp folder, or this throws
 * before anything is launched.
 */
export function testProfileEnv(logDir, callerEnv = {}) {
  const roots = [logDir];
  for (const key of WRITE_PATH_KEYS) {
    if (callerEnv[key] === undefined) continue;
    if (!callerEnv[key] || !insideTempFolder(callerEnv[key])) {
      throw new Error(`Unsafe window test: ${key} must be inside the system temp folder (${os.tmpdir()}), not "${callerEnv[key]}".`);
    }
    roots.push(callerEnv[key]);
  }
  return {
    MENTOR_LOG_DIR: logDir, MENTOR_ENV_FILE: "", MENTOR_SECURE_DIR: path.join(logDir, "secure"), MENTOR_SANDBOX_DIR: path.join(logDir, "sandbox"),
    MENTOR_WINDOW_FILE: path.join(logDir, "window.json"), MENTOR_SESSION_DATA_DIR: path.join(logDir, "session"),
    MENTOR_CACHE_DIR: path.join(logDir, "cache"),
    ...callerEnv,
    MENTOR_TEST_ROOT: roots.join(";"),
  };
}

export async function launchApp({ env = {}, args = [], port = 9240 } = {}) {
  const running = execFileSync("tasklist", ["/FI", "IMAGENAME eq electron.exe", "/NH"], { windowsHide: true }).toString();
  if (/electron\.exe/i.test(running)) throw new Error("Kiritan is already open. Close it first (only one can run at a time).");

  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-e2e-logs-"));
  let profile;
  try {
    profile = testProfileEnv(logDir, env);
  } catch (err) {
    fs.rmSync(logDir, { recursive: true, force: true });
    throw err;
  }
  const childEnv = { ...process.env, ...profile };
  delete childEnv.ELECTRON_RUN_AS_NODE; // VS Code sets this, and it stops Electron from opening a window
  const app = spawn(path.join(MENTOR, "node_modules", "electron", "dist", "electron.exe"),
    [MENTOR, `--remote-debugging-port=${port}`, ...args], { env: childEnv, stdio: "ignore" });
  let exited = false;
  let exitCode = null;
  app.on("exit", (code) => { exited = true; exitCode = code; });

  // If the test stops early (it fails, throws, ends, or you press Ctrl+C), the app is closed and the test's temp
  // folder deleted. A hard kill of this process (Task Manager, a timeout's TerminateProcess) runs no handler; then
  // only the temp folder is left, since nothing is written outside it.
  // The WHOLE process tree is killed (Electron's helper processes and a voice engine the app started), synchronously,
  // then the folder is deleted with an explicit retry loop. Measured 2026-11-29: right after the tree kill a helper still
  // held the folder for a few milliseconds, the delete failed with EPERM after 20 ms, and rmSync's own maxRetries
  // didn't retry it, so the folder stayed (3 of 3 tries). This handler may also run inside process 'exit', where nothing
  // asynchronous can run, hence the synchronous pause (at most 5 s).
  const cleanup = () => {
    if (!exited && app.pid) {
      try { execFileSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch { /* already gone */ }
    }
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (let attempt = 0; attempt < 25; attempt++) {
      try {
        fs.rmSync(logDir, { recursive: true, force: true });
        return;
      } catch {
        Atomics.wait(pause, 0, 0, 200); // still in use: wait 200 ms and try again
      }
    }
  };
  const onSignal = (signal) => {
    cleanup();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("exit", cleanup);
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  const removeCleanup = () => {
    process.off("exit", cleanup);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  };

  let target;
  for (let i = 0; i < 80 && !target && !exited; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === "page" && t.url.includes("index.html"));
    } catch { /* not up yet */ }
    if (!target) await sleep(250);
  }
  if (!target) {
    cleanup();
    removeCleanup();
    if (exitCode === UNSAFE_TEST_PROFILE_EXIT) throw new Error(`Kiritan refused to start: a file it writes would be outside the test folder (exit code ${exitCode}; see app/paths.js).`);
    throw new Error(exited ? `The Kiritan window didn't open (the app exited with code ${exitCode}).` : "The Kiritan window didn't open.");
  }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => { ws.onopen = resolve; });
  let id = 1;
  const pending = new Map();
  const pageErrors = [];
  ws.onmessage = (message) => {
    const data = JSON.parse(message.data);
    if (data.id && pending.has(data.id)) {
      pending.get(data.id)(data);
      pending.delete(data.id);
    }
    if (data.method === "Runtime.exceptionThrown") pageErrors.push(data.params.exceptionDetails.exception?.description ?? data.params.exceptionDetails.text);
  };
  // If the window closes while a call is waiting for its answer, that answer never comes. Settle every waiting
  // call as "closed" so nothing waits forever (found 2026-11-28: the build suite hung 25 minutes in quit()).
  ws.onclose = () => {
    for (const settle of pending.values()) settle({ closed: true });
    pending.clear();
  };
  const cdp = (method, params = {}) => new Promise((resolve) => {
    const n = id++;
    pending.set(n, resolve);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  await cdp("Runtime.enable");

  const evaluate = async (expression) => {
    const r = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.closed) throw new Error("The connection to the Kiritan window closed");
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? "evaluate failed");
    return r.result?.result?.value;
  };
  const waitFor = async (label, expression, timeoutMs = 30000) => {
    const until = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < until) {
      if (exited) throw new Error(`The app closed while waiting for: ${label}`);
      try {
        if (await evaluate(expression)) return true;
      } catch (err) {
        lastError = err; // the page may still be loading, so try again
      }
      await sleep(100);
    }
    if (lastError) throw new Error(`Timed out waiting for: ${label} (last error: ${lastError.message})`);
    throw new Error(`Timed out waiting for: ${label}`);
  };
  const screenshot = async (file) => {
    const r = await cdp("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(file, Buffer.from(r.result.data, "base64"));
  };
  const quit = async () => {
    // The app closing IS the expected result, so its answer may never arrive: wait at most 3 s for it.
    await Promise.race([evaluate("window.mentor.quit()").catch(() => {}), sleep(3000)]);
    for (let i = 0; i < 40 && !exited; i++) await sleep(250);
    if (!exited) app.kill();
    // The web storage lives in logDir now, and Electron's helper processes may hold its files for a moment after exit.
    try {
      fs.rmSync(logDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (err) {
      console.log(`  (note: couldn't delete the test's temp folder ${logDir}: ${err.code ?? err.message})`);
    }
    removeCleanup(); // closed and cleaned normally: the early-stop cleanup isn't needed any more
    return exited;
  };
  return { app, evaluate, waitFor, screenshot, quit, pageErrors, logDir, isExited: () => exited };
}

// Records speech inside the page so tests can check it.
// Phase 4: speech arrives sentence by sentence. __speeches has one entry per speech (its full text),
// __chunks has every sentence with when it arrived.
export const RECORD_SPEECH = `(() => {
  window.__speeches = [];
  window.__chunks = [];
  const original = handlers["speak-chunk"];
  handlers["speak-chunk"] = (d) => {
    window.__chunks.push({ turn: d.turn, index: d.index, text: d.text, at: performance.now() });
    if (d.index === 0) window.__speeches.push(d.full);
    original(d);
  };
  const windowsVoice = handlers["speak-start"];
  handlers["speak-start"] = (d) => { window.__speeches.push(d.text); windowsVoice(d); };
  return true;
})()`;

// A fingerprint of YOUR window settings: the saved size and place (mentor/cache/window.json) and the window's web
// storage (localStorage: the collapsed panel, the open Code row) in Electron's folder for this app. Window tests must
// never change them (M1 Step 0, finding 5): compare the fingerprint before and after a run.
export function personalWindowState() {
  const appName = JSON.parse(fs.readFileSync(path.join(MENTOR, "package.json"), "utf8")).name;
  const places = [path.join(MENTOR, "cache", "window.json"), path.join(process.env.APPDATA ?? "", appName, "Local Storage")];
  const hash = crypto.createHash("sha256");
  const add = (p) => {
    let stat;
    try { stat = fs.statSync(p); } catch { hash.update(`${p}: absent\n`); return; }
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(p).sort()) add(path.join(p, name));
      return;
    }
    hash.update(`${p}: ${stat.size}\n`);
    hash.update(fs.readFileSync(p));
  };
  places.forEach(add);
  return hash.digest("hex");
}

export function check(condition, message) {
  if (!condition) throw new Error(`FAILED: ${message}`);
  console.log(`  ✔ ${message}`);
}
