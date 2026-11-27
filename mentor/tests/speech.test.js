// Phase 4: how Kiritan speaks (never code), sentence by sentence, and spoken commands.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { prepareSpeechText, splitSentences, SpeechPipeline } from "../speech.js";
import { parseVoiceCommand, normalizeUtterance, commandPhrases } from "../voice-commands.js";
import { transcribe, windowsRecognizerAvailable, cleanTranscript } from "../voice-input.js";

test("code is never read aloud: blocks skipped, long inline code becomes 'this code'", () => {
  const text = "Use `console.log` here. Like this:\n```js\nfunction greet(name) { return name; }\n```\nThen `const total = scores.reduce((a, b) => a + b, 0);` works.";
  const spoken = prepareSpeechText(text);
  assert.doesNotMatch(spoken, /function|return|reduce|=>/);
  assert.match(spoken, /Use console dot log here/);
  assert.match(spoken, /Then this code works/);
});

test("paths, file names, symbols, links and numbers are spoken like a person would", () => {
  assert.equal(prepareSpeechText("Open lessons/phase-1-javascript/01-hello/hello.js now"), "Open hello dot js now");
  assert.equal(prepareSpeechText("Use === not ==, and => for arrows"), "Use triple equals not double equals , and arrow for arrows");
  assert.equal(prepareSpeechText("Line 6: average is 1.5"), "Line six: average is one point five");
  assert.equal(prepareSpeechText("See https://example.com/docs first"), "See a link first");
  assert.equal(prepareSpeechText("Call `greet()` with 3 names 🎉"), "Call greet with three names");
  assert.equal(prepareSpeechText("6行目の`print`を見て", "japanese"), "6行目のprintを見て", "Japanese keeps digits");
});

test("sentences: tiny pieces are joined, long ones are cut at commas, Japanese punctuation works", () => {
  assert.deepEqual(splitSentences("Good job. Line six uses print. JavaScript prints with console dot log instead!"),
    ["Good job. Line six uses print.", "JavaScript prints with console dot log instead!"]);
  const long = splitSentences(`${"word ".repeat(30)}, ${"more ".repeat(30)}.`, 120);
  assert.ok(long.length >= 2 && long.every((s) => s.length <= 125));
  assert.deepEqual(splitSentences("すごいですね。次はreturnを使ってみましょう！"), ["すごいですね。", "次はreturnを使ってみましょう！"]);
  assert.equal(splitSentences("One. ".repeat(40)).length <= 8, true);
});

test("speech pipeline: the first sentence is sent before the rest is made, in order", async () => {
  const sent = [];
  const startedAt = Date.now();
  const pipeline = new SpeechPipeline({
    synthesize: async (sentence) => { await new Promise((r) => setTimeout(r, 60)); return Buffer.from(sentence); },
    send: (type, data) => sent.push({ type, data, at: Date.now() - startedAt }),
  });
  const text = "The first sentence is right here. The second sentence follows after it. The third sentence ends everything.";
  await pipeline.speak(text);
  const chunks = sent.filter((s) => s.type === "speak-chunk");
  assert.deepEqual(chunks.map((c) => c.data.index), [0, 1, 2]);
  assert.ok(chunks[0].at < chunks[2].at - 80, "the first piece arrives well before the last one");
  assert.deepEqual(sent.at(-1), { type: "speak-chunks-done", data: { turn: 1, count: 3, full: text }, at: sent.at(-1).at });
});

test("speech pipeline: new speech or Stop cancels the rest; a failing voice falls back", async () => {
  const sent = [];
  const pipeline = new SpeechPipeline({
    synthesize: async (s) => { await new Promise((r) => setTimeout(r, 40)); return Buffer.from(s); },
    send: (type, data) => sent.push({ type, turn: data.turn, text: data.text }),
  });
  const first = pipeline.speak("Old speech one is long enough. Old speech two is long enough. Old three here is long.");
  await new Promise((r) => setTimeout(r, 50));
  await pipeline.speak("Brand new speech that replaces it.");
  await first;
  assert.ok(sent.filter((s) => s.turn === 1 && s.type === "speak-chunk").length < 3, "the old speech stopped early");
  assert.ok(!sent.some((s) => s.turn === 1 && s.type === "speak-chunks-done"), "the old speech never 'finished'");
  assert.equal(sent.filter((s) => s.turn === 2 && s.type === "speak-chunk").length, 1);

  const failing = new SpeechPipeline({ synthesize: async () => { throw new Error("engine down"); }, send: () => {} });
  assert.equal(await failing.speak("Hello there, how are you?"), false, "so main.js can use the Windows voice");
});

test("spoken commands are recognized only as whole sentences", () => {
  assert.deepEqual(parseVoiceCommand("Run the tests."), { action: "runTests", label: "Run tests" });
  assert.deepEqual(parseVoiceCommand("Kiritan, more help please"), { action: "moreHelp", label: "More help" });
  assert.equal(parseVoiceCommand("Hey Kiritan next step")?.action, "next");
  assert.equal(parseVoiceCommand("STOP!")?.action, "stop");
  assert.equal(parseVoiceCommand("I'm stuck")?.action, "moreHelp");
  assert.equal(parseVoiceCommand("why should I stop the loop early?"), null, "a real question is not a command");
  assert.equal(parseVoiceCommand("teach me loops"), null, "teach me ... is routed to Teach mode, not a command");
  assert.equal(normalizeUtterance("  Could you   review my code, please?  "), "review my code");
  assert.ok(commandPhrases().includes("teach me loops"));
  assert.equal(cleanTranscript("[BLANK_AUDIO] run the tests (music)"), "run the tests");
});

// The real Windows recognizer, fed a voice file made by Windows' own text-to-speech (offline).
function speakToWav(text, file) {
  const ps = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo 16000, ([System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen), ([System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SetOutputToWaveFile('${file.replace(/'/g, "''")}', $format)
$s.Speak('${text.replace(/'/g, "''")}')
$s.Dispose()`;
  execFileSync("powershell.exe", ["-NoProfile", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")], { windowsHide: true });
  return fs.readFileSync(file);
}

test("real Windows recognizer: spoken commands and a 'teach me' request are heard correctly (offline)", async (t) => {
  if (!(await windowsRecognizerAvailable())) {
    t.skip("Windows' English speech recognizer isn't installed on this computer");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-voice-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = { voiceInput: { engine: "windows" } };
  for (const [said, expected] of [["Run the tests", "runTests"], ["More help", "moreHelp"], ["Next step", "next"]]) {
    const { text, engine } = await transcribe(speakToWav(said, path.join(dir, "a.wav")), { config, phrases: commandPhrases() });
    assert.equal(engine, "windows");
    assert.equal(parseVoiceCommand(text)?.action, expected, `heard "${text}" for "${said}"`);
  }
  const { text } = await transcribe(speakToWav("Teach me loops", path.join(dir, "b.wav")), { config, phrases: commandPhrases() });
  assert.match(text.toLowerCase(), /teach me loops/);
});
