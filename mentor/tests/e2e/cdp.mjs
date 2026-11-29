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
export const WRITE_PATH_KEYS = ["MENTOR_CACHE_DIR", "MENTOR_WINDOW_FILE", "MENTOR_SESSION_DATA_DIR", "MENTOR_LOG_DIR", "MENTOR_SECURE_DIR", "MENTOR_SANDBOX_DIR", "MENTOR_BRIDGE_FILE"];
// The learner's real bridge file: no test may create it (their normal VS Code connects to whatever it points at).
export const REAL_BRIDGE_FILE = path.join(os.homedir(), ".code-hero", "bridge.json");

/**
 * The test profile for one window launch: every file the app writes goes under `logDir` (a fresh temp folder).
 *   MENTOR_ENV_FILE="" means "no Groq key": window tests never use your real key or quota unless a test asks.
 *   MENTOR_SECURE_DIR: their own audit key and anchor, never your real ones (M0 Step 3).
 *   MENTOR_SANDBOX_DIR: their own sandbox folder too (M0 Step 5).
 *   MENTOR_WINDOW_FILE + MENTOR_SESSION_DATA_DIR: their own window size and web storage (localStorage), so your
 *     personal window settings never change a result and are never overwritten (M1 Step 0, finding 5).
 *   MENTOR_CACHE_DIR: their own settings.json (speech speed), portrait cache and engine pid file (M2 isolation fix;
 *     before it, the voice suite wrote your real mentor/cache/settings.json).
 *   MENTOR_BRIDGE_FILE: their own VS Code bridge file. Before it, bridge-on suites wrote ~/.code-hero/bridge.json, and
 *     your normal VS Code connected to the test app within 2 s and sent it your open file (measured 2026-11-29).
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
    MENTOR_CACHE_DIR: path.join(logDir, "cache"), MENTOR_BRIDGE_FILE: path.join(logDir, "bridge.json"),
    ...callerEnv,
    MENTOR_TEST_ROOT: roots.join(";"),
  };
}

/** The TCP ports a process is listening on (Windows' own view: netstat). Used to prove a disabled bridge can't receive. */
export function listeningPorts(pid) {
  const out = ["TCP", "TCPv6"].map((proto) => execFileSync("C:\\Windows\\System32\\NETSTAT.EXE", ["-ano", "-p", proto], { windowsHide: true }).toString()).join("\n");
  return out.split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .filter((cols) => cols.length >= 5 && cols[3] === "LISTENING" && Number(cols[4]) === pid)
    .map((cols) => ({ address: cols[1], port: Number(cols[1].split(":").pop()) }));
}

/** The bridge's own counts (tests only: GET /stats, token from the TEST bridge file). Counts and paths, never contents. */
export async function bridgeStats(bridgeFile) {
  const info = JSON.parse(fs.readFileSync(bridgeFile, "utf8"));
  const res = await fetch(`http://127.0.0.1:${info.port}/stats`, { headers: { Authorization: `Bearer ${info.token}` }, signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`the bridge's /stats answered ${res.status}`);
  return res.json();
}

// Phrases Kiritan's prompts contain ONLY when VS Code context was attached (prompts.askMessages, core.editorFacts,
// core.terminalFacts). Checking for them never needs the editor's actual contents.
export const EDITOR_PROMPT_MARKERS = [
  "the file I have open in VS Code", "VS Code reports these problems", "VS Code shows no problems in this file",
  "My cursor is on line", "The file has unsaved changes", "I selected lines", "My last terminal command",
];
export const editorMarkersIn = (texts) => EDITOR_PROMPT_MARKERS.filter((m) => texts.some((t) => String(t).includes(m)));

/**
 * Installed in the window right after launch: counts editor events and records voice stages (times, sizes and
 * lengths only; never the spoken text or any code).
 */
export async function installRecorder(app) {
  await app.waitFor("window script", `typeof handlers === "object"`, 30000);
  await app.evaluate(`(() => {
    if (window.__rec) return true;
    const now = () => Math.round(performance.timeOrigin + performance.now());
    const rec = window.__rec = { editorEvents: 0, connectionEvents: 0, stages: [] };
    const stage = (ev, detail = "") => { if (rec.stages.length < 400) rec.stages.push({ at: now(), ev, detail }); };
    const wrap = (name, before) => { const original = handlers[name]; handlers[name] = (d) => { before(d); return original?.(d); }; };
    wrap("editor", () => { rec.editorEvents++; });
    wrap("editor-connection", () => { rec.connectionEvents++; });
    wrap("info", (d) => { if (/VOICEVOX|voice/i.test(String(d?.message ?? ""))) stage("info", String(d.message).slice(0, 60)); });
    wrap("portrait", () => stage("portrait"));
    wrap("job-done", () => stage("answer finished"));
    wrap("speak-chunk", (d) => stage("chunk arrived", "#" + d.index + ", " + String(d.text ?? "").length + " chars"));
    wrap("speak-chunks-done", (d) => stage("all chunks made", "count " + d.count));
    const OriginalAudio = window.Audio;
    window.Audio = function (url) {
      const audio = new OriginalAudio(url);
      for (const e of ["playing", "ended", "error", "stalled"]) audio.addEventListener(e, () => stage("audio " + e));
      return audio;
    };
    return true;
  })()`);
}

/** A file's state for "did it change?" checks: "absent", or its time and size (never its contents). */
export function fileState(file) {
  try {
    const s = fs.statSync(file);
    return `${s.mtimeMs}|${s.size}`;
  } catch {
    return "absent";
  }
}

/**
 * For suites that run with the bridge OFF (stop, smoke): proves no VS Code context can reach Kiritan.
 *   1. The receiving boundary doesn't exist: Windows' netstat shows the app listening on no port except the test's
 *      DevTools port, so not a single /context message, accepted OR rejected, can arrive.
 *   2. No bridge file was created: neither the test profile's nor the learner's real one.
 *   3. No editor context is in Kiritan: no editor events, no file, selection or problems (M2 Step 1 adds WorkContext).
 *   4. No editor-derived text is in any AI request (checked by phrase; the requests themselves are never printed).
 */
export async function checkNoEditorContext(app, { devtoolsPort, aiTexts, realBridgeBefore }) {
  const extra = listeningPorts(app.pid).filter((p) => p.port !== devtoolsPort);
  check(extra.length === 0, `the bridge is off: Kiritan listens on no port except this test's DevTools port${extra.length ? ` (also: ${extra.map((p) => p.address).join(", ")})` : ""}, so no /context message, accepted or rejected, can reach it`);
  check(!fs.existsSync(path.join(app.logDir, "bridge.json")) && fileState(REAL_BRIDGE_FILE) === realBridgeBefore, "no bridge file was created (neither the test's own nor your real ~/.code-hero/bridge.json)");
  const s = await editorState(app);
  check(s.editorEvents === 0 && s.connectionEvents === 0 && !s.file && !s.selection && s.problems === 0 && !s.badgeOn, `no editor context entered Kiritan (${s.editorEvents} editor events; no file, selection or problems; VS Code badge off)`);
  const found = editorMarkersIn(aiTexts);
  check(aiTexts.length > 0 && found.length === 0, `no editor-derived text in any of the ${aiTexts.length} AI requests${found.length ? ` (found: ${found.join(", ")})` : ""}`);
}

/** What the window knows about VS Code context: event counts and its editor state (no file contents). */
export async function editorState(app) {
  return JSON.parse(await app.evaluate(`JSON.stringify({
    editorEvents: window.__rec?.editorEvents ?? null,
    connectionEvents: window.__rec?.connectionEvents ?? null,
    file: ui.editor?.file ?? null,
    selection: ui.editor?.selection ?? null,
    problems: (ui.editor?.problems ?? []).length,
    badgeOn: document.getElementById("vscode-badge").classList.contains("on"),
  })`));
}

/**
 * Voice diagnostics (2026-11-29, for the unresolved intermittent voice timeout): battery, the voice engine's device,
 * engine readiness and the speech stages. Facts only; anything unknown is labeled, never guessed.
 */
export async function voiceDiagnostics(app, { since = null } = {}) {
  const d = JSON.parse(await app.evaluate(`(async () => {
    let battery = null;
    try { if (navigator.getBattery) { const b = await navigator.getBattery(); battery = { level: Math.round(b.level * 100), charging: b.charging }; } } catch {}
    let main = null;
    try { main = await window.mentor.diagnostics(); } catch {}
    return JSON.stringify({ battery, main, stages: window.__rec?.stages ?? null, origin: Math.round(performance.timeOrigin) });
  })()`));
  const engine = d.main?.voiceEngine;
  const power = d.main ? (d.main.onBatteryPower === null ? "power source unknown" : d.main.onBatteryPower ? "on battery" : "on AC power") : "power source unavailable";
  const lines = [
    `  voice diagnostics: battery ${d.battery ? `${d.battery.level}% (${d.battery.charging ? "charging" : "not charging"})` : "level unavailable"}, ${power}`,
    `    engine device: ${engine ? `${engine.device}${engine.directmlAdapter ? ` on "${engine.directmlAdapter}"` : ""} (${engine.startedByApp ? "from the engine's own log" : "unverified"}; ${engine.note})` : "unavailable"}`,
    `    engine ready after: ${engine?.readyAfterMs != null ? `${(engine.readyAfterMs / 1000).toFixed(1)} s` : "unknown"}`,
  ];
  if (d.stages?.length) {
    const t0 = since ?? d.stages[0].at;
    lines.push(`    stages (s after ${since ? "the test's start" : "the first stage"}): ${d.stages.map((s) => `${((s.at - t0) / 1000).toFixed(1)} ${s.ev}${s.detail ? ` (${s.detail})` : ""}`).join("; ")}`);
  } else {
    lines.push("    stages: none recorded");
  }
  return lines.join("\n");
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
  return {
    app, evaluate, waitFor, screenshot, quit, pageErrors, logDir, isExited: () => exited,
    pid: app.pid,
    bridgeFile: profile.MENTOR_NO_BRIDGE ? null : profile.MENTOR_BRIDGE_FILE, // the TEST bridge file (never the real one)
  };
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
