// Speaks for the terminal version of the mentor.
// It uses the VOICEVOX character voice when it can, and the free Windows voice otherwise.
// (The floating app plays VOICEVOX audio itself, so the character can move while she talks.)

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as voicevox from "./voicevox.js";

let current = null; // the PowerShell process that is playing or speaking right now
let turn = 0;       // goes up every time we start or stop talking

/** Speaks the text. The promise finishes when the speaking is done. */
export async function speak(text, config) {
  stop();
  const myTurn = turn;
  if (!text) return;

  if (config.voiceEngine === "voicevox") {
    try {
      const wav = await voicevox.synthesize(config.voicevox, voicevox.prepareForSpeech(text, config.voiceLanguage));
      if (myTurn !== turn) return; // Something newer started talking.
      const file = path.join(os.tmpdir(), `codehero-voice-${Date.now()}.wav`);
      fs.writeFileSync(file, wav);
      await runPowerShell(`(New-Object System.Media.SoundPlayer '${file.replace(/'/g, "''")}').PlaySync()`);
      fs.rm(file, { force: true }, () => {});
      return;
    } catch {
      // VOICEVOX isn't available, so use the Windows voice below.
    }
  }
  if (myTurn !== turn) return;
  await speakWithWindows(text, config);
}

/** Speaks with the voice built into Windows (no internet needed). */
export function speakWithWindows(text, config = {}) {
  if (current) current.kill();
  const clean = cleanForSpeech(text);
  if (!clean) return Promise.resolve();

  // Pass the text as base64 so quotes or symbols in it can't break the command.
  const textBase64 = Buffer.from(clean, "utf8").toString("base64");
  const speed = Math.max(-10, Math.min(10, Math.round(Number(config.voiceRate) || 0)));
  const chooseVoice = config.voiceName
    ? `try { $s.SelectVoice('${String(config.voiceName).replace(/'/g, "''")}') } catch {}`
    : "";
  return runPowerShell(`
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.Rate = ${speed}
${chooseVoice}
$t = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${textBase64}'))
$s.Speak($t)
`);
}

export function stop() {
  turn++;
  if (current) {
    current.kill();
    current = null;
  }
}

function runPowerShell(script) {
  return new Promise((resolve) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { stdio: "ignore", windowsHide: true },
    );
    current = child;
    const done = () => {
      if (current === child) current = null;
      resolve();
    };
    child.on("exit", done);
    child.on("error", done);
  });
}

// Removes Markdown symbols and code blocks so the voice doesn't read "asterisk asterisk".
function cleanForSpeech(text) {
  return String(text)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[`*_#>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
}
