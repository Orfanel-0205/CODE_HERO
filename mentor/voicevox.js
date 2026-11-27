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
  if (!vv.autoStart) return false;

  const exe = vv.enginePath || defaultEnginePath();
  if (!fs.existsSync(exe)) {
    onInfo(`VOICEVOX wasn't found at ${exe}. Install it from https://voicevox.hiroshiba.jp or set "enginePath" in config.json.`);
    return false;
  }
  const { hostname, port } = new URL(vv.url);
  const args = ["--host", hostname, "--port", port || "50021"];
  if (vv.useGpu) args.push("--use_gpu"); // much faster: about 0.4 s per sentence instead of 9 s

  onInfo("· Starting the VOICEVOX voice engine...");
  startedEngine = spawn(exe, args, { cwd: path.dirname(exe), windowsHide: true, stdio: "ignore" });
  startedEngine.on("exit", () => { startedEngine = null; });
  startedEngine.on("error", () => { startedEngine = null; });
  if (pidFile && startedEngine.pid) {
    try {
      fs.mkdirSync(path.dirname(pidFile), { recursive: true });
      fs.writeFileSync(pidFile, String(startedEngine.pid));
    } catch { /* not important */ }
  }

  for (let i = 0; i < 60; i++) {
    if (await isRunning(vv.url)) return true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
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
