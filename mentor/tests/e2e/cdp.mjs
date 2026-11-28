// Starts the real Kiritan window and controls it through the Chrome DevTools Protocol (built into Electron).
// Used by the end-to-end tests. Nothing here is part of the app itself.

import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MENTOR = path.resolve(import.meta.dirname, "..", "..");
export const ROOT = path.resolve(MENTOR, "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchApp({ env = {}, args = [], port = 9240 } = {}) {
  const running = execFileSync("tasklist", ["/FI", "IMAGENAME eq electron.exe", "/NH"], { windowsHide: true }).toString();
  if (/electron\.exe/i.test(running)) throw new Error("Kiritan is already open. Close it first (only one can run at a time).");

  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-e2e-logs-"));
  // MENTOR_ENV_FILE="" means "no Groq key": window tests never use your real key or quota unless a test asks.
  // MENTOR_SECURE_DIR: window tests get their own audit key and anchor, never your real ones (M0 Step 3).
  // MENTOR_SANDBOX_DIR: window tests get their own sandbox folder too (M0 Step 5).
  // MENTOR_WINDOW_FILE + MENTOR_SESSION_DATA_DIR: their own window size and web storage (localStorage), so your
  // personal window settings never change a result and are never overwritten (M1 Step 0, finding 5).
  const childEnv = {
    ...process.env, MENTOR_LOG_DIR: logDir, MENTOR_ENV_FILE: "", MENTOR_SECURE_DIR: path.join(logDir, "secure"), MENTOR_SANDBOX_DIR: path.join(logDir, "sandbox"),
    MENTOR_WINDOW_FILE: path.join(logDir, "window.json"), MENTOR_SESSION_DATA_DIR: path.join(logDir, "session"), ...env,
  };
  delete childEnv.ELECTRON_RUN_AS_NODE; // VS Code sets this, and it stops Electron from opening a window
  const app = spawn(path.join(MENTOR, "node_modules", "electron", "dist", "electron.exe"),
    [MENTOR, `--remote-debugging-port=${port}`, ...args], { env: childEnv, stdio: "ignore" });
  let exited = false;
  app.on("exit", () => { exited = true; });

  let target;
  for (let i = 0; i < 80 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === "page" && t.url.includes("index.html"));
    } catch { /* not up yet */ }
    if (!target) await sleep(250);
  }
  if (!target) {
    app.kill();
    throw new Error("The Kiritan window didn't open.");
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
