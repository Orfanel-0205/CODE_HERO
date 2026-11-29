// The floating CODE HERO window: a character that stays on top of your screen and mentors you.
// This is Electron's "main process". It runs Node.js, owns the window,
// and connects the window to the mentor's brain (core.js).

import { app, BrowserWindow, globalShortcut, ipcMain, powerMonitor, screen } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { Mentor, MENTOR_DIR, describeCrash } from "../core.js";
import { Teacher } from "../teaching.js";
import { CoWorker } from "../cowork.js";
import { LiveCommentator } from "../live.js";
import { Planner } from "../planner.js";
import { GitCoach } from "../gitcoach.js";
import { startBridge } from "../bridge.js";
import * as ai from "../ai.js";
import * as voicevox from "../voicevox.js";
import * as windowsVoice from "../voice.js";
import { SpeechPipeline } from "../speech.js";
import * as voiceInput from "../voice-input.js";
import { parseVoiceCommand, commandPhrases } from "../voice-commands.js";
import { appPaths, UNSAFE_TEST_PROFILE_EXIT } from "./paths.js";

const APP_DIR = import.meta.dirname;
// Window tests pass their own cache folder, window file and web-storage folder (tests/e2e/cdp.mjs), so your personal
// settings never change a test result and tests never overwrite them. Without these variables nothing changes.
// M2 test-isolation fix: with MENTOR_TEST_ROOT set (tests only), Kiritan refuses to start if any file she writes would
// land outside the test's folders. Checked here, before the lock below and before anything is read or written.
let PATHS;
try {
  PATHS = appPaths({ mentorDir: MENTOR_DIR });
} catch (err) {
  console.error(`Kiritan refused to start: ${err.message}`);
  process.exit(UNSAFE_TEST_PROFILE_EXIT);
}
const CACHE_DIR = PATHS.cacheDir;
const WINDOW_FILE = PATHS.windowFile;
const ENGINE_PID_FILE = PATHS.enginePidFile;
const SETTINGS_FILE = PATHS.settingsFile; // small preferences, like speech speed

function loadSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")); } catch { return {}; }
}
function saveSettings(settings) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings));
  } catch { /* not important */ }
}

// Only one mentor at a time.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// Tests only: the window's web storage (localStorage: the collapsed panel, the open Code row) goes to the test's own
// folder. Only "sessionData" moves; "userData" stays, so the one-Kiritan-at-a-time lock above works as before.
if (process.env.MENTOR_SESSION_DATA_DIR) {
  fs.mkdirSync(process.env.MENTOR_SESSION_DATA_DIR, { recursive: true });
  app.setPath("sessionData", process.env.MENTOR_SESSION_DATA_DIR);
}

const mentor = new Mentor();
const teacher = new Teacher(mentor); // Teach / Pair / Debug modes and the hint ladder (Phase 3)
const coworker = new CoWorker(mentor); // Code with me: proposals you accept or reject (Phase 4.5)
const live = new LiveCommentator(mentor); // names what you write as you type (Phase 4.6)
const planner = new Planner(mentor);      // plan a project, then build it step by step (Phase 4.6)
const gitCoach = new GitCoach(mentor);    // commit messages and Git safety (Phase 4.6)
const config = mentor.config;
let win = null;
let voiceOn = config.voice;
let speechTurn = 0;
let voiceReady = Promise.resolve(false);
let credit = "";
let bridge = null; // lets the VS Code extension connect (Phase 2)
const settings = loadSettings();
let speechSpeed = Number(settings.speechSpeed) || config.voicevox.speed || 1;
const voicePhrases = commandPhrases();

// ---------- Never crash silently: log the problem and keep going ----------

function logError(kind, err) {
  // M0 Step 2: secrets hidden and your home folder written as "~", in the file AND in the popup.
  const crash = describeCrash(kind, err);
  try {
    fs.mkdirSync(mentor.logDir, { recursive: true });
    fs.appendFileSync(path.join(mentor.logDir, "errors.log"), crash.line);
  } catch { /* nowhere to write */ }
  send("job-error", { message: `Something went wrong inside Kiritan (saved in logs/errors.log): ${crash.message}` });
}
process.on("uncaughtException", (err) => logError("uncaughtException", err));
process.on("unhandledRejection", (err) => logError("unhandledRejection", err));

// ---------- Send the mentor's events to the window ----------

function send(type, data = null) {
  if (win && !win.isDestroyed()) win.webContents.send("mentor:event", type, data);
}

for (const type of ["info", "ready", "state", "job-start", "loading", "thinking", "token", "job-done",
  "job-error", "job-cancelled", "queued", "checking", "evidence", "stopped", "activity", "watch-ok", "countdown",
  "editor", "editor-connection", "terminal", "teaching", "tests", "analysis", "provider-usage", "job-reset",
  "proposal", "code-gate", "live", "project-plan", "git-coach", "db-status", "audit-status", "sandbox-status"]) {
  mentor.on(type, (data) => send(type, data));
}
mentor.on("say", (text) => speak(text)); // short spoken lines from the Teacher (no AI)
mentor.on("ready", () => speak(readyLine()));
mentor.on("job-done", (job) => { if (!job.quiet) speak(job.summary); });
mentor.on("stopped", () => stopSpeaking());

function readyLine() {
  return config.voiceLanguage === "japanese"
    ? "準備できたよ！一緒にコードを書こう！"
    : `${config.characterName} is ready. Let's code!`;
}

// ---------- Voice ----------

// Phase 4: speech is made one sentence at a time. The first sentence plays while the next is made.
const speech = new SpeechPipeline({
  synthesize: (sentence, speed) => voicevox.synthesize({ ...config.voicevox, speed }, sentence),
  send: (type, data) => { if (voiceOn) send(type, data); },
});

async function speak(text) {
  if (!voiceOn || !text) return;
  const turn = ++speechTurn;
  if (config.voiceEngine === "voicevox" && (await voiceReady)) {
    if (turn !== speechTurn) return;
    const ok = await speech.speak(text, { language: config.voiceLanguage, speed: speechSpeed });
    if (ok) return;
    send("info", { message: "VOICEVOX couldn't speak, so I'm using the Windows voice instead.", level: "warn" });
  }
  if (turn !== speechTurn) return;
  send("speak-start", { text });
  await windowsVoice.speakWithWindows(text, config);
  if (turn === speechTurn) send("speak-end");
}

function stopSpeaking() {
  speechTurn++; // anything still being made is thrown away
  speech.stop();
  windowsVoice.stop();
  send("speak-stop");
}

// ---------- Voice input (Phase 4): you talk, Kiritan writes it down ----------

// Spoken commands run right away. Anything else becomes a question (or "teach me ...").
function runVoiceCommand(action) {
  const mode = teacher.state.mode;
  const actions = {
    stop: () => { mentor.stop(); stopSpeaking(); },
    pause: () => send("speech-control", { action: "pause" }),
    resume: () => send("speech-control", { action: "resume" }),
    moreHelp: () => teacher.moreHelp(),
    runTests: () => mentor.runTests(),
    next: () => ({ teach: () => teacher.teachNext(), pair: () => teacher.pairNext(), debug: () => teacher.debugNext() })[mode]?.(),
    back: () => ({ teach: () => teacher.teachBack(), debug: () => teacher.debugBack() })[mode]?.(),
    checkStep: () => (mode === "pair" ? teacher.pairCheck() : mentor.reviewLast()),
    review: () => mentor.reviewLast(),
    fullReview: () => mentor.fullReview(),
    look: () => mentor.lookAtScreen({ countdown: 0 }),
    debug: () => teacher.startDebug(),
  };
  if (action.startsWith("mode:")) return teacher.setMode(action.slice(5));
  if (action.startsWith("code:")) return runCodeCommand(action.slice(5));
  if (action === "git:check") return gitCoach.handle("check");
  actions[action]?.();
}

// "fix this", "write it", "accept"... (Code with me). A waiting lessons question is answered first.
function runCodeCommand(what) {
  const pending = coworker.latestPending();
  if (coworker.gate && (what === "write" || what === "hint")) return coworker.answerGate(what);
  switch (what) {
    case "fix": return coworker.request({ kind: "fix", source: "voice" });
    case "write": return coworker.request({ kind: "write", source: "voice" });
    case "tests": return coworker.request({ kind: "tests", source: "voice" });
    case "step": return teacher.writePairStep();
    case "hint": return teacher.moreHelp();
    case "accept": return pending ? coworker.accept(pending.id, { via: "voice" }) : send("info", { message: "✍ There's no change waiting to accept.", level: "warn" });
    case "reject": return pending ? coworker.reject(pending.id) : send("info", { message: "✍ There's no change waiting.", level: "warn" });
    default: return null;
  }
}

async function handleVoiceInput(wav) {
  const audio = Buffer.from(wav ?? []);
  if (audio.length < 1000) return { error: "That recording was empty. Hold the 🎤 a bit longer." };
  if (audio.length > 2_000_000) return { error: "That recording was too long. Keep it under 15 seconds." }; // 16 kHz mono ≈ 32 KB/s
  try {
    const result = await voiceInput.transcribe(audio, { config, phrases: voicePhrases });
    if (!result.text) return { error: "I didn't catch that. Try again, a little closer to the microphone." };
    const command = parseVoiceCommand(result.text);
    if (command) runVoiceCommand(command.action);
    else if (!teacher.routeQuestion(result.text)) mentor.ask(result.text);
    return { text: result.text, engine: result.engine, ms: result.ms, command: command?.label ?? null };
  } catch (err) {
    return { error: `Voice input failed: ${err.message}` };
  }
}

// The microphone may only be used by Kiritan's own page, and only for audio (never the camera).
function allowMicrophoneOnly(contents) {
  contents.session.setPermissionRequestHandler((wc, permission, callback, details) => {
    const audioOnly = (details?.mediaTypes ?? ["audio"]).every((type) => type === "audio");
    callback(permission === "media" && wc === contents && audioOnly);
  });
  contents.session.setPermissionCheckHandler((wc, permission) => permission === "media" && wc === contents);
}

// Finds a recognizer in the background (the check takes about a second), then sets the global hotkey.
// The hotkey toggles recording even while you're typing in VS Code.
let voiceEngine; // undefined = still checking, null = none available, otherwise "windows" or "whisper"
function voiceInputInfo() {
  return {
    engine: voiceEngine ?? null,
    checking: voiceEngine === undefined,
    hotkey: config.voiceInput?.hotkey ?? null,
    maxSeconds: config.voiceInput?.maxSeconds ?? 15,
  };
}
async function setupVoiceInput() {
  voiceEngine = await voiceInput.chooseEngine(config).catch(() => null);
  send("voice-input", voiceInputInfo());
  const hotkey = config.voiceInput?.hotkey;
  if (!voiceEngine || !hotkey) return;
  const shown = hotkey.replace(/Control/, "Ctrl");
  // When it works, the 🎤 button's tooltip says so. The status bar only hears about problems, so this
  // background check never overwrites something more important (like "⏹ Stopped.").
  try {
    if (!globalShortcut.register(hotkey, () => send("voice-toggle"))) {
      send("info", { message: `🎤 ${shown} is taken by another app, so use the 🎤 button to talk.`, level: "warn" });
    }
  } catch (err) {
    send("info", { message: `🎤 Couldn't set the hotkey (${err.message}). Use the 🎤 button.`, level: "warn" });
  }
}

async function startVoice() {
  if (config.voiceEngine !== "voicevox") return false;
  const ok = await voicevox.ensureEngine(config.voicevox, (message) => send("info", { message }), { pidFile: ENGINE_PID_FILE });
  if (!ok) {
    send("info", { message: "VOICEVOX isn't available, so I'll use the Windows voice.", level: "warn" });
    return false;
  }
  credit = await voicevox.creditFor(config.voicevox).catch(() => "VOICEVOX");
  send("credit", credit);
  const portrait = await loadPortrait();
  if (portrait) send("portrait", portrait);
  send("info", { message: `✓ ${config.characterName}'s voice is ready (VOICEVOX).`, level: "ok" });
  return true;
}

// The character's picture comes from your own VOICEVOX app and is cached in mentor/cache.
async function loadPortrait() {
  const file = path.join(CACHE_DIR, `portrait-${config.voicevox.speakerUuid}.png`);
  try {
    if (!fs.existsSync(file)) {
      if (!(await voicevox.isRunning(config.voicevox.url))) return null;
      const base64 = await voicevox.getPortrait(config.voicevox);
      if (!base64) return null;
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(file, Buffer.from(base64, "base64"));
    }
    return `data:image/png;base64,${fs.readFileSync(file).toString("base64")}`;
  } catch {
    return null;
  }
}

// ---------- PC load readout (every 5 s, only while the window is visible) ----------

let gpuAvailable = true;
function readGpu() {
  if (!gpuAvailable) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("nvidia-smi", ["--query-gpu=memory.used,memory.total,utilization.gpu", "--format=csv,noheader,nounits"],
      { windowsHide: true, timeout: 3000 }, (err, out) => {
        if (err) {
          if (err.code === "ENOENT") gpuAvailable = false;
          return resolve(null);
        }
        const [usedMB, totalMB, utilization] = out.trim().split(",").map((n) => Number(n));
        resolve({ usedMB, totalMB, utilization });
      });
  });
}

async function sampleResources() {
  if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return;
  const appMB = Math.round(app.getAppMetrics().reduce((sum, m) => sum + (m.memory?.workingSetSize ?? 0), 0) / 1024);
  const models = await ai.ps(config.ollamaUrl).catch(() => []);
  const loaded = models.map((m) => ({
    name: m.name,
    sizeGB: +(m.size / 1e9).toFixed(1),
    gpuPercent: m.size ? Math.round((m.size_vram / m.size) * 100) : 0,
  }));
  send("resources", { appMB, loaded, gpu: await readGpu(), busy: mentor.state.busy, waiting: mentor.queue.length });
}

// ---------- The window ----------

function createWindow() {
  win = new BrowserWindow({
    ...(savedBounds() ?? defaultBounds()),
    minWidth: 380,
    minHeight: 560,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    alwaysOnTop: true,
    maximizable: false,
    fullscreenable: false,
    title: "CODE HERO Mentor",
    webPreferences: {
      preload: path.join(APP_DIR, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  win.setAlwaysOnTop(true, "floating");

  // Hide this window from screenshots, so the AI sees your code instead of the mentor.
  if (config.hideFromScreenshots && !process.argv.includes("--allow-capture")) {
    win.setContentProtection(true);
  }

  // Security: the window may only show Kiritan's own page. No navigating away, no pop-ups.
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  allowMicrophoneOnly(win.webContents);

  win.loadFile(path.join(APP_DIR, "index.html"));

  let saveTimer;
  const saveBounds = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      try {
        fs.mkdirSync(path.dirname(WINDOW_FILE), { recursive: true });
        fs.writeFileSync(WINDOW_FILE, JSON.stringify(win.getBounds()));
      } catch { /* not important */ }
    }, 600);
  };
  win.on("move", saveBounds);
  win.on("resize", saveBounds);
  win.on("closed", () => { win = null; });
}

function defaultBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  const width = 460;
  const height = Math.min(800, area.height);
  return { width, height, x: area.x + area.width - width - 12, y: area.y + area.height - height };
}

// Reopen where you left it, unless that spot is off-screen now.
function savedBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(WINDOW_FILE, "utf8"));
    const visible = screen.getAllDisplays().some(({ workArea: a }) =>
      b.x < a.x + a.width - 60 && b.x + b.width > a.x + 60 && b.y >= a.y - 20 && b.y < a.y + a.height - 60);
    return visible ? b : null;
  } catch {
    return null;
  }
}

// ---------- Messages from the window ----------
// Requests return right away. Results arrive later as events, so the window never freezes.

ipcMain.handle("mentor:init", async () => ({
  status: mentor.status(),
  voiceOn,
  portrait: await loadPortrait(),
  credit,
  today: mentor.todayActivity(),
  stats: mentor.todayStats(),
  editor: mentor.editorSummary(true),
  teaching: teacher.snapshot(),
  providerUsage: mentor.usageSummary(), // M1 Step 5: local usage per provider (counts only)
  live: live.recent,
  plan: planner.view(),
  db: mentor.dbStatus,
  audit: mentor.auditStatus,
  sandbox: mentor.sandboxStatus,
  speechSpeed,
  voiceInput: voiceInputInfo(),
}));
ipcMain.handle("mentor:voice-input", (_event, wav) => handleVoiceInput(wav));
ipcMain.handle("mentor:speech-speed", (_event, value) => {
  speechSpeed = Math.min(1.6, Math.max(0.8, Number(value) || 1));
  saveSettings({ ...loadSettings(), speechSpeed });
  return speechSpeed;
});
ipcMain.handle("mentor:explain-problem", () => { mentor.explainCurrentProblem(); });
// Voice diagnostics (2026-11-29, for an unresolved intermittent voice timeout): facts only, nothing is changed.
// The engine's device comes from its own log, and only when THIS app started the engine.
ipcMain.handle("mentor:diagnostics", () => ({
  voiceEngine: voicevox.engineDiagnostics(),
  onBatteryPower: typeof powerMonitor.isOnBatteryPower === "function" ? powerMonitor.isOnBatteryPower() : null,
}));
ipcMain.handle("mentor:ask", (_event, question, options) => {
  const text = String(question ?? "").slice(0, 2000);
  // M1 Step 3: only an explicit true counts as "general, no code" (per question); anything else stays local.
  const general = options?.general === true;
  // M1 Step 4: the cloud is allowed only if the window SHOWED ☁ for this question (missing → local, fail closed).
  const allowCloud = options?.allowCloud === true;
  if (!teacher.routeQuestion(text)) mentor.ask(text, { general, allowCloud }); // "teach me loops" opens Teach mode (no AI)
});
// M1 Step 3: where a question would go, shown under the ask box before you send it (no AI call, nothing sent).
ipcMain.handle("mentor:preview-route", (_event, question, options) =>
  mentor.previewRoute(String(question ?? "").slice(0, 2000), { general: options?.general === true }));
// Every Teach / Pair / Debug / hint button goes through here.
// Code with me: request / accept / reject / undo / gate (answers come back as "proposal" events).
// Plan a project / Commit coach / explain a live comment (Phase 4.6).
ipcMain.handle("mentor:plan", async (_event, action, payload) => {
  try {
    return await planner.handle(String(action), payload ?? {});
  } catch (err) {
    send("job-error", { message: err.message });
    return { ok: false, error: err.message };
  }
});
ipcMain.handle("mentor:git", () => gitCoach.handle("check"));
ipcMain.handle("mentor:explain-live", (_event, item) => {
  const e = mentor.activeEditor();
  if (!e || typeof e.content !== "string") return { ok: false };
  const line = Math.max(1, Number(item?.line) || 1);
  const code = e.content.split(/\r?\n/).slice(line - 1, line + 7).join("\n");
  return mentor.handleEditorCommand({ command: "explain", file: e.file, content: e.content, code, name: String(item?.term ?? "this code").slice(0, 80), startLine: line });
});
ipcMain.handle("mentor:code", (_event, action, payload) => {
  try {
    return coworker.handle(String(action), payload ?? {});
  } catch (err) {
    send("job-error", { message: err.message });
    return { ok: false, error: err.message };
  }
});
ipcMain.handle("mentor:teach", (_event, action, payload) => {
  try {
    return teacher.handle(String(action), payload ?? {});
  } catch (err) {
    send("job-error", { message: err.message });
    return teacher.snapshot();
  }
});
ipcMain.handle("mentor:review", () => { mentor.reviewLast(); });
ipcMain.handle("mentor:full-review", () => { mentor.fullReview(); });
ipcMain.handle("mentor:look", () => { mentor.lookAtScreen({ countdown: 0 }); });
ipcMain.handle("mentor:stop", () => {
  mentor.stop();
  stopSpeaking();
  return mentor.status();
});
ipcMain.handle("mentor:mode", () => mentor.toggleMode());
ipcMain.handle("mentor:review-mode", () =>
  mentor.setReviewMode(mentor.state.reviewMode === "learning" ? "engineering" : "learning"));
ipcMain.handle("mentor:watch", () => mentor.setScreenWatch(!mentor.state.screenWatch));
ipcMain.handle("mentor:language", () =>
  mentor.setLanguage(config.voiceLanguage === "english" ? "japanese" : "english"));
ipcMain.handle("mentor:voice", () => {
  voiceOn = !voiceOn;
  if (!voiceOn) stopSpeaking();
  return voiceOn;
});
ipcMain.on("mentor:stop-talking", stopSpeaking);
ipcMain.on("mentor:click-through", (_event, ignore) => {
  if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(Boolean(ignore), { forward: true });
});
ipcMain.on("mentor:quit", () => app.quit());

// ---------- App life cycle ----------

app.on("second-instance", () => {
  if (win) {
    win.show();
    win.focus();
  }
});
app.on("window-all-closed", () => app.quit());

let quitting = false;
app.on("before-quit", (event) => {
  if (quitting) return;
  quitting = true;
  event.preventDefault();
  stopSpeaking();
  globalShortcut.unregisterAll();
  voicevox.stopEngine();
  Promise.allSettled([bridge?.close(), mentor.shutdown()]).finally(() => app.exit(0));
});

app.whenReady().then(async () => {
  createWindow();
  await new Promise((resolve) => win.webContents.once("did-finish-load", resolve));
  voiceReady = startVoice();
  setInterval(sampleResources, 5000).unref?.();
  setupVoiceInput();
  if (config.vscode.enabled && PATHS.bridgeFile) { // tests can turn the bridge off (MENTOR_NO_BRIDGE)
    try {
      // Tests use their own bridge file (MENTOR_BRIDGE_FILE), so your normal VS Code never finds a test app, and get a
      // counting endpoint (/stats) to check what really arrived. Your real Kiritan uses ~/.code-hero/bridge.json.
      bridge = await startBridge(mentor, { file: PATHS.bridgeFile, statsEndpoint: Boolean(process.env.MENTOR_TEST_ROOT) });
      send("info", { message: "· Ready for VS Code. Install the Kiritan extension to connect it." });
    } catch (err) {
      send("info", { message: `Couldn't open the VS Code bridge: ${err.message}`, level: "warn" });
    }
  }
  try {
    await mentor.start();
  } catch (err) {
    send("job-error", { message: err.message });
  }
});
