// End-to-end for Phase 4 in the real window (fake AI, no VS Code bridge, real VOICEVOX + real recognizer):
//   1. The 🎤 button records from a (fake) microphone. Chromium plays a WAV file as the mic.
//      "Teach me loops" is written down offline and opens Teach mode on Loops.
//   2. A spoken command ("next step") moves the lesson forward.
//   3. A long answer is spoken sentence by sentence, in order, and the first sentence starts early.
//   4. Pause / resume, speed, Stop, and "a new question interrupts her" all work.
// The fake mic file is made with Windows' own text-to-speech, so nothing is downloaded.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { launchApp, check, RECORD_SPEECH, MENTOR, installRecorder, voiceDiagnostics } from "./cdp.mjs";
import { startFakeOllama } from "../helpers/fake-ollama.js";

const out = path.join(MENTOR, "bench", "results");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-voice-e2e-"));

// Windows text-to-speech → a 16 kHz mono WAV, with silence before and after (like a real person pausing).
function speakToWav(text, file, { before = 300, after = 4000 } = {}) {
  const q = (s) => `'${s.replace(/'/g, "''")}'`;
  const ps = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo 16000, ([System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen), ([System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SetOutputToWaveFile(${q(file)}, $format)
$p = New-Object System.Speech.Synthesis.PromptBuilder
$p.AppendBreak([TimeSpan]::FromMilliseconds(${before}))
$p.AppendText(${q(text)})
$p.AppendBreak([TimeSpan]::FromMilliseconds(${after}))
$s.Speak($p)
$s.Dispose()`;
  execFileSync("powershell.exe", ["-NoProfile", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")], { windowsHide: true });
  return fs.readFileSync(file);
}

const micFile = path.join(tmp, "mic.wav");
speakToWav("Teach me loops.", micFile);
const nextStepWav = speakToWav("Next step.", path.join(tmp, "next.wav"), { after: 600 });

// M2 isolation fix: this suite changes the speech speed, which is saved in settings.json. It must land in the test's
// own profile (app/paths.js, MENTOR_CACHE_DIR), never in your real mentor/cache/settings.json: same bytes, same time.
const REAL_SETTINGS = path.join(MENTOR, "cache", "settings.json");
const realSettingsState = () => {
  try {
    return `${fs.statSync(REAL_SETTINGS).mtimeMs}|${fs.readFileSync(REAL_SETTINGS, "utf8")}`;
  } catch {
    return "absent";
  }
};
const realSettingsBefore = realSettingsState();

const fake = await startFakeOllama();
const app = await launchApp({
  env: { MENTOR_OLLAMA_URL: fake.url, MENTOR_NO_BRIDGE: "1" },
  port: 9246,
  // Chromium's built-in test microphone: it "hears" the WAV file instead of a real mic. No permission pop-up.
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${micFile}%noloop`],
});
const { evaluate, waitFor } = app;
const status = () => evaluate(`document.getElementById("status").textContent`);
let failed = false;
let originalSpeed = 1;

const startedAt = Date.now();
try {
  console.log("Voice e2e (Phase 4: voice input, sentence-by-sentence speech, pause/speed/stop; fake AI)");
  await installRecorder(app);
  await waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 60000);
  await evaluate(RECORD_SPEECH);
  originalSpeed = await evaluate("ui.speechSpeed");
  await waitFor("voice input ready", `ui.voiceInput.engine && !document.getElementById("btn-mic").disabled`, 20000);
  check(true, `voice input is ready, offline (${await evaluate("ui.voiceInput.engine")} recognizer)`);
  check(/Ctrl\+Alt\+Space/.test(await evaluate(`document.getElementById("btn-mic").title`)), "the 🎤 button shows the hotkey");

  // ---- 1. Talk: 🎤 → "Teach me loops" → Teach mode on Loops ----
  await evaluate(`document.getElementById("btn-mic").click()`);
  await waitFor("recording", `document.getElementById("btn-mic").classList.contains("recording")`, 5000);
  check(/Listening/.test(await status()), "the window shows she's listening");
  await app.screenshot(path.join(out, "e2e-voice-listening.png"));
  await sleep(2800);
  await evaluate(`handlers["voice-toggle"]()`); // the same path as the Ctrl+Alt+Space hotkey
  await waitFor("transcribed", `/You said|→|didn't catch|failed/.test(document.getElementById("status").textContent)`, 30000);
  const heard = await status();
  check(/teach me loops/i.test(heard), `the recording was written down offline: ${heard}`);
  await waitFor("Teach mode", `ui.teaching?.mode === "teach" && ui.teaching.teach?.conceptId === "loops"`, 5000);
  check(true, "saying \"teach me loops\" opened Teach mode on Loops");
  check(!(await evaluate(`document.getElementById("btn-mic").classList.contains("recording")`)), "the mic stopped (its light is off)");

  await waitFor("spoken lesson start", `window.__speeches.some((s) => /learn loops/i.test(s))`, 90000);
  check(true, "she says the lesson start out loud");

  // ---- 2. A spoken command, through the real recognizer and the real app ----
  const b64 = nextStepWav.toString("base64");
  const result = await evaluate(`window.mentor.voiceInput(Uint8Array.from(atob(${JSON.stringify(b64)}), (c) => c.charCodeAt(0)))`);
  check(result.command === "Next", `"next step" is a command, not a question: ${JSON.stringify(result)}`);
  await waitFor("teach step 2", `ui.teaching?.teach?.step === 2`, 5000);
  check(true, "the spoken command moved the lesson to step 2");
  const chatsBefore = fake.requests.filter((r) => r.path === "/api/chat").length;
  check(chatsBefore === 0, "commands and \"teach me\" used no AI");

  // ---- 3. A long answer is spoken sentence by sentence ----
  await waitFor("quiet", `!ui.speaking`, 30000);
  fake.respond = () => [
    "GOOD: You asked a clear question.",
    "```js\nfor (let i = 0; i < 3; i++) { console.log(i); }\n```",
    "SAY: A loop repeats the same code many times. Use `console.log(i)` inside it to watch each round. The loop stops when its condition becomes false.",
  ].join("\n");
  const asked = await evaluate(`(() => {
    window.__askedAt = performance.now();
    document.getElementById("ask-input").value = "what is a loop?";
    document.getElementById("ask-form").requestSubmit();
    return true;
  })()`);
  check(asked, "asked a question by typing");
  await waitFor("first sentence", `window.__chunks.some((c) => /repeats the same code/.test(c.text))`, 60000);
  const firstAt = await evaluate(`window.__chunks.find((c) => /repeats the same code/.test(c.text)).at - window.__askedAt`);
  await waitFor("controls", `!document.getElementById("speech-controls").classList.contains("hidden")`, 5000);
  check(true, "⏸ and speed controls appear next to her bubble while she talks");
  await app.screenshot(path.join(out, "e2e-voice-speaking.png"));

  // Pause right away, while the first sentence plays
  await evaluate(`document.getElementById("btn-pause").click()`);
  const pausedAt = await evaluate(`ui.audio?.currentTime ?? -1`);
  await sleep(700);
  check(await evaluate(`ui.speech.paused && (ui.audio ? ui.audio.paused : true)`), "⏸ pauses her");
  check(await evaluate(`ui.audio?.currentTime ?? -1`) === pausedAt, "while paused, the voice doesn't move on");
  check((await evaluate(`document.getElementById("btn-pause").textContent`)) === "▶", "the button turns into ▶");
  await evaluate(`document.getElementById("btn-pause").click()`);
  await sleep(400);
  check(await evaluate(`!ui.speech.paused && (!ui.audio || !ui.audio.paused)`), "▶ resumes her");

  // Speed: applies to the sentence playing now and is saved for next time
  await evaluate(`document.getElementById("btn-speed").click()`);
  await waitFor("speed changed", `ui.speechSpeed !== ${originalSpeed}`, 3000);
  const speed = await evaluate("ui.speechSpeed");
  check(Math.abs(speed - (originalSpeed >= 1.6 ? 0.8 : [0.8, 1, 1.2, 1.4, 1.6].find((v) => v > originalSpeed + 0.01))) < 0.01, `speed button goes to the next speed (${speed}×)`);
  check((await evaluate(`document.getElementById("btn-speed").textContent`)) === `${speed.toFixed(1)}×`, "the button shows the new speed");
  const rate = await evaluate(`ui.audio ? ui.audio.playbackRate * (ui.audio.chunkSpeed || 1) : null`);
  check(rate === null || Math.abs(rate - speed) < 0.01, "the sentence playing now changed speed too");
  const testSettings = path.join(app.logDir, "cache", "settings.json");
  check(fs.existsSync(testSettings) && Math.abs(JSON.parse(fs.readFileSync(testSettings, "utf8")).speechSpeed - speed) < 0.01, "the new speed was saved in the TEST profile's settings.json");
  check(realSettingsState() === realSettingsBefore, "your real mentor/cache/settings.json is untouched (same bytes, same time)");

  await waitFor("all sentences", `ui.speech.expected !== null && !ui.speaking`, 60000);
  const turn = await evaluate(`window.__chunks.at(-1).turn`);
  const chunks = await evaluate(`window.__chunks.filter((c) => c.turn === ${turn})`);
  check(chunks.length >= 2 && chunks.every((c, i) => c.index === i), `the answer was spoken in ${chunks.length} sentences, in order`);
  check(chunks.every((c) => !/[`(){};]|for \(let/.test(c.text)), "no code was read aloud");
  check(chunks.some((c) => /console dot log/.test(c.text)), "a short code name is said like a person would (\"console dot log\")");
  console.log(`  ⏱ first sentence ${Math.round(firstAt)} ms after asking; last one ${Math.round(chunks.at(-1).at - chunks[0].at)} ms after the first`);

  // ---- 4. Stop, and "a new question interrupts her" ----
  fake.respond = () => "GOOD: ok.\nSAY: This is a long answer with many words so it takes a while to say. It keeps going for another sentence after that one. And then there is a third sentence too.";
  const askAgain = (q) => evaluate(`(() => { document.getElementById("ask-input").value = ${JSON.stringify(q)}; document.getElementById("ask-form").requestSubmit(); return true; })()`);
  await askAgain("explain loops again");
  await waitFor("speaking", `ui.speaking && ui.audio && !ui.audio.paused`, 60000);
  await evaluate(`document.getElementById("btn-stop").click()`);
  await sleep(1500);
  check(await evaluate(`!ui.speaking && !ui.audio && ui.speech.queue.length === 0`), "Stop silences her, and the sentences still on their way are dropped");
  check(await evaluate(`document.getElementById("speech-controls").classList.contains("hidden")`), "the controls hide when she stops");

  await askAgain("one more time please");
  await waitFor("speaking again", `ui.speaking && ui.audio && !ui.audio.paused`, 60000);
  const speakingTurn = await evaluate("ui.speech.turn");
  await askAgain("actually, what is a variable?");
  await sleep(200);
  check(await evaluate(`!ui.speaking || ui.speech.turn !== ${speakingTurn}`), "asking a new question interrupts her old answer");

  check(app.pageErrors.length === 0, `no errors in the window${app.pageErrors.length ? `: ${app.pageErrors.join(" | ")}` : ""}`);
} catch (err) {
  failed = true;
  console.error(`\n${err.message}`);
  await app.screenshot(path.join(out, "e2e-voice-failure.png")).catch(() => {});
  console.error(`  status: ${await status().catch(() => "?")}`);
} finally {
  // Printed on every run (pass or fail), so a failed run can be compared with passing ones.
  console.log(await voiceDiagnostics(app, { since: startedAt }).catch(() => "  voice diagnostics: unavailable (the window was already closed)"));
  await evaluate(`window.mentor.setSpeechSpeed(${originalSpeed})`).catch(() => {}); // (the test profile's speed)
  await app.quit();
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
// Checked again after the app has quit (and even when the test failed): your real settings never changed.
if (realSettingsState() === realSettingsBefore) {
  console.log("  ✔ after quitting: your real mentor/cache/settings.json is still untouched");
} else {
  failed = true;
  console.error("  ✖ FAILED: your real mentor/cache/settings.json changed during this test");
}

console.log(failed ? "\nVoice e2e FAILED" : "\nVoice e2e passed");
process.exit(failed ? 1 : 0);
