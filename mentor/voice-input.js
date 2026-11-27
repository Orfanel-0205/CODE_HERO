// Voice input: you talk, Kiritan writes it down. Fully offline: the audio never leaves your laptop.
//   windows  Microsoft's speech recognizer, built into Windows (no download needed)
//   whisper  whisper.cpp, more accurate. Optional: installed with `npm run setup:whisper` after you agree.
// "auto" uses Whisper when it's installed, otherwise the Windows recognizer.

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const WHISPER_DIR = path.join(import.meta.dirname, "tools", "whisper");

export function whisperPaths(config) {
  let model = config.voiceInput?.whisperModel ?? "ggml-base.en.bin";
  // If the chosen model isn't there but another one is (e.g. tiny.en was installed), use that one.
  if (!fs.existsSync(path.join(WHISPER_DIR, model))) {
    try { model = fs.readdirSync(WHISPER_DIR).find((f) => /^ggml-.*\.bin$/.test(f)) ?? model; } catch { /* not installed */ }
  }
  return { exe: path.join(WHISPER_DIR, "whisper-cli.exe"), model: path.join(WHISPER_DIR, model) };
}

export function whisperInstalled(config) {
  const { exe, model } = whisperPaths(config);
  return fs.existsSync(exe) && fs.existsSync(model);
}

function runPowerShell(script, { timeoutMs = 30000, signal } = {}) {
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { windowsHide: true, timeout: timeoutMs, signal, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve(String(stdout).trim())));
  });
}

let windowsAvailable = null;
/** Is Microsoft's English recognizer installed? (Checked once.) */
export async function windowsRecognizerAvailable() {
  if (windowsAvailable === null) {
    try {
      const out = await runPowerShell("Add-Type -AssemblyName System.Speech; @([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | Where-Object { $_.Culture.Name -like 'en-*' }).Count", { timeoutMs: 15000 });
      windowsAvailable = Number(out) > 0;
    } catch {
      windowsAvailable = false;
    }
  }
  return windowsAvailable;
}

/** Which recognizer to use right now, or null if none is available. */
export async function chooseEngine(config) {
  const wanted = config.voiceInput?.engine ?? "auto";
  if (wanted === "off") return null;
  if ((wanted === "auto" || wanted === "whisper") && whisperInstalled(config)) return "whisper";
  if ((wanted === "auto" || wanted === "windows") && (await windowsRecognizerAvailable())) return "windows";
  return null;
}

/**
 * Turns a recording (16 kHz mono WAV) into text.
 * phrases: command phrases that help the Windows recognizer ("run the tests", "teach me loops"...).
 * Returns { text, engine, ms }.
 */
export async function transcribe(wav, { config, phrases = [], signal } = {}) {
  const engine = await chooseEngine(config);
  if (!engine) throw new Error("No speech recognizer is available. Voice input needs Windows' English recognizer or Whisper.");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codehero-voice-"));
  const file = path.join(dir, "speech.wav");
  fs.writeFileSync(file, wav);
  const started = Date.now();
  try {
    const text = engine === "whisper" ? await whisperTranscribe(file, config, signal) : await windowsTranscribe(file, phrases, signal);
    return { text: cleanTranscript(text), engine, ms: Date.now() - started };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true }); // the recording is deleted right away
  }
}

/** Removes recognizer noise like [BLANK_AUDIO] or (music). */
export function cleanTranscript(text) {
  return String(text ?? "").replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
}

async function windowsTranscribe(file, phrases, signal) {
  const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const phraseList = phrases.length ? `@(${phrases.map(quote).join(",")})` : "@()";
  const out = await runPowerShell(`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$culture = New-Object System.Globalization.CultureInfo 'en-US'
$engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine $culture
$engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
$phrases = ${phraseList}
if ($phrases.Count -gt 0) {
  $choices = New-Object System.Speech.Recognition.Choices
  foreach ($p in $phrases) { $choices.Add($p) }
  $builder = New-Object System.Speech.Recognition.GrammarBuilder $choices
  $builder.Culture = $culture
  $engine.LoadGrammar((New-Object System.Speech.Recognition.Grammar $builder))
}
$engine.SetInputToWaveFile(${quote(file)})
$parts = @()
while ($true) {
  try { $r = $engine.Recognize() } catch { break }
  if ($null -eq $r) { break }
  $parts += $r.Text
}
$engine.Dispose()
[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes(($parts -join ' ')))
`, { signal });
  return Buffer.from(out.split(/\r?\n/).pop() || "", "base64").toString("utf8");
}

function whisperTranscribe(file, config, signal) {
  const { exe, model } = whisperPaths(config);
  const threads = String(Math.max(2, Math.min(8, os.cpus().length - 2)));
  return new Promise((resolve, reject) => {
    execFile(exe, ["-m", model, "-f", file, "-l", "en", "-nt", "-np", "-t", threads],
      { cwd: WHISPER_DIR, windowsHide: true, timeout: 60000, signal, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => (err ? reject(new Error(String(stderr).trim().split("\n").pop() || err.message)) : resolve(String(stdout))));
  });
}
