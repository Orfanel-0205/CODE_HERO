// Talks to VOICEVOX, the free voice engine, so your mentor can speak with a character's voice.
// While the engine runs, its API docs are at http://127.0.0.1:50021/docs
//
// Character voices have their own rules. Kiritan's: credit "VOICEVOX:東北きりたん"
// whenever you share audio or an app that uses her voice. Details: https://zunko.jp/con_ongen_kiyaku.html

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { prepareSpeechText } from "./speech.js";

const JSON_HEADERS = { "Content-Type": "application/json" };
let startedEngine = null; // the engine process, if this app started it
let adoptedPid = null;    // an engine this app started before a crash, cleaned up on quit
let pidFilePath = null;   // remembers the engine's process id between runs
// Voice diagnostics (2026-11-29, for an unresolved intermittent voice timeout). Facts only: which device the engine
// says it uses (from its own log, kept to device lines only) and how long it took to answer. Nothing is changed.
let engineFacts = { startedByApp: false, deviceLines: [], startRequestedAt: null, readyAt: null, note: "engine not checked yet" };

/**
 * Reads the engine's own device lines. GPU mode (measured 2026-11-29): "DirectMLにはGPU 0が使われます", then
 * "GPU 0: \"NVIDIA ...\"", and "DirectML (device_id=0)を利用します". CPU mode: "CPUを利用します".
 * Returns { device, adapter, lines }: device/adapter are null when the log doesn't say (unverified).
 */
export function parseEngineDevice(text) {
  const lines = String(text ?? "").split(/\r?\n/)
    .filter((l) => /GPU|DirectML|CUDA|CPUを利用|を利用します/.test(l))
    .map((l) => l.replace(/^\S+\s+INFO\s+\S+\s*/, "").trim().slice(0, 160))
    .slice(0, 12);
  const chosen = lines.map((l) => l.match(/^(.+?)を利用します$/)?.[1]).find(Boolean) ?? null;
  const dmlIndex = lines.map((l) => l.match(/DirectMLにはGPU (\d+)が使われます/)?.[1]).find((x) => x != null);
  const adapter = dmlIndex == null ? null : (lines.map((l) => l.match(new RegExp(`^GPU ${dmlIndex}: "([^"]+)"`))?.[1]).find(Boolean) ?? null);
  return { device: chosen, adapter: chosen && /DirectML/.test(chosen) ? adapter : null, lines };
}

/** What is known about the voice engine right now. Unknown things are labeled, never guessed. */
export function engineDiagnostics() {
  const parsed = parseEngineDevice(engineFacts.deviceLines.join("\n"));
  return {
    startedByApp: engineFacts.startedByApp,
    device: parsed.device ?? (engineFacts.startedByApp ? "unknown (the engine's log didn't say yet)" : "unavailable (this app didn't start the engine, so its log isn't available)"),
    directmlAdapter: parsed.adapter ?? (parsed.device && /DirectML/.test(parsed.device) ? "unknown" : null),
    readyAfterMs: engineFacts.startRequestedAt && engineFacts.readyAt ? engineFacts.readyAt - engineFacts.startRequestedAt : null,
    note: engineFacts.note,
  };
}

export function defaultEnginePath() {
  return path.join(process.env.LOCALAPPDATA ?? "", "Programs", "VOICEVOX", "vv-engine", "run.exe");
}

export async function isRunning(url) {
  try {
    const res = await fetch(`${url}/version`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Makes sure the engine is running, starting it in the background if needed. Returns true when ready.
 * pidFile: where to remember the engine's process id, so an engine left behind by a crash
 * gets reused or cleaned up next time instead of staying around forever.
 */
export async function ensureEngine(vv, onInfo = () => {}, { pidFile = null } = {}) {
  pidFilePath = pidFile;
  const leftover = readPid(pidFile);
  if (await isRunning(vv.url)) {
    engineFacts = { startedByApp: false, deviceLines: [], startRequestedAt: null, readyAt: null, note: "the engine was already running" };
    // Is it the engine WE started before a crash? Then stop it when we quit, like normal.
    if (leftover && isEngineProcess(leftover)) {
      adoptedPid = leftover;
      onInfo("· Reusing the VOICEVOX engine left over from last time.");
    }
    return true;
  }
  if (leftover && isEngineProcess(leftover)) {
    onInfo("· Cleaning up a stuck VOICEVOX engine from last time...");
    try { process.kill(leftover); } catch { /* already gone */ }
  }
  removePidFile();
  if (!vv.autoStart) {
    engineFacts = { startedByApp: false, deviceLines: [], startRequestedAt: null, readyAt: null, note: "the engine wasn't running, and auto-start is off" };
    return false;
  }

  const exe = vv.enginePath || defaultEnginePath();
  if (!fs.existsSync(exe)) {
    engineFacts = { startedByApp: false, deviceLines: [], startRequestedAt: null, readyAt: null, note: "the engine program wasn't found" };
    onInfo(`VOICEVOX wasn't found at ${exe}. Install it from https://voicevox.hiroshiba.jp or set "enginePath" in config.json.`);
    return false;
  }
  const { hostname, port } = new URL(vv.url);
  const args = ["--host", hostname, "--port", port || "50021"];
  if (vv.useGpu) args.push("--use_gpu"); // much faster: about 0.4 s per sentence instead of 9 s

  onInfo("· Starting the VOICEVOX voice engine...");
  engineFacts = { startedByApp: true, deviceLines: [], startRequestedAt: Date.now(), readyAt: null, note: `started by this app${vv.useGpu ? " with the GPU flag" : " without the GPU flag"}` };
  // The engine's output is read so its device lines can be kept (at most 12, nothing else is stored). It must be read
  // to the end either way: an unread pipe would block the engine.
  startedEngine = spawn(exe, args, { cwd: path.dirname(exe), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const keepDeviceLines = (chunk) => {
    if (engineFacts.deviceLines.length >= 12) return;
    for (const line of String(chunk).split(/\r?\n/)) {
      if (/GPU|DirectML|CUDA|を利用します/.test(line) && engineFacts.deviceLines.length < 12) engineFacts.deviceLines.push(line.slice(0, 200));
    }
  };
  startedEngine.stdout.on("data", keepDeviceLines);
  startedEngine.stderr.on("data", keepDeviceLines);
  startedEngine.on("exit", () => { startedEngine = null; });
  startedEngine.on("error", () => { startedEngine = null; });
  if (pidFile && startedEngine.pid) {
    try {
      fs.mkdirSync(path.dirname(pidFile), { recursive: true });
      fs.writeFileSync(pidFile, String(startedEngine.pid));
    } catch { /* not important */ }
  }

  for (let i = 0; i < 60; i++) {
    if (await isRunning(vv.url)) {
      engineFacts.readyAt = Date.now();
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  engineFacts.note += "; it never answered within 60 s";
  return false;
}

/** Stops the engine, but only if this app started it. */
export function stopEngine() {
  if (startedEngine) {
    startedEngine.kill();
    startedEngine = null;
  } else if (adoptedPid) {
    try { process.kill(adoptedPid); } catch { /* already gone */ }
    adoptedPid = null;
  }
  removePidFile();
}

function readPid(file) {
  if (!file) return null;
  try {
    const pid = Number(fs.readFileSync(file, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function removePidFile() {
  if (pidFilePath) fs.rmSync(pidFilePath, { force: true });
}

// Safety check: only ever touch a process that really is the VOICEVOX engine (run.exe).
// Process ids get reused, so an old id might belong to a different program by now.
export function isEngineProcess(pid) {
  try {
    const out = execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { windowsHide: true }).toString();
    return /"run\.exe"/i.test(out);
  } catch {
    return false;
  }
}

/** Turns text into speech. Returns the audio as a WAV file in a Buffer. */
export async function synthesize(vv, text) {
  const queryRes = await fetch(
    `${vv.url}/audio_query?speaker=${vv.speakerId}&text=${encodeURIComponent(text)}`,
    { method: "POST" },
  );
  if (!queryRes.ok) throw new Error(`VOICEVOX audio_query failed (${queryRes.status})`);
  const query = await queryRes.json();
  query.speedScale = vv.speed ?? 1;

  const audioRes = await fetch(`${vv.url}/synthesis?speaker=${vv.speakerId}`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(query),
  });
  if (!audioRes.ok) throw new Error(`VOICEVOX synthesis failed (${audioRes.status})`);
  return Buffer.from(await audioRes.arrayBuffer());
}

/** The character's picture from your VOICEVOX app, as base64 PNG (or null). */
export async function getPortrait(vv) {
  const res = await fetch(`${vv.url}/speaker_info?speaker_uuid=${vv.speakerUuid}`);
  if (!res.ok) return null;
  const info = await res.json();
  return info.portrait ?? null;
}

/** The credit line required by the character's terms, like "VOICEVOX:東北きりたん". */
export async function creditFor(vv) {
  const res = await fetch(`${vv.url}/speakers`);
  if (!res.ok) return "VOICEVOX";
  const speakers = await res.json();
  const speaker = speakers.find((s) => s.speaker_uuid === vv.speakerUuid);
  return speaker ? `VOICEVOX:${speaker.name}` : "VOICEVOX";
}

/**
 * Cleans text before speaking (skips code, says symbols as words, numbers become words in English).
 * The rules live in speech.js, so the terminal and the window speak the same way.
 */
export function prepareForSpeech(text, language) {
  return prepareSpeechText(text, language);
}
