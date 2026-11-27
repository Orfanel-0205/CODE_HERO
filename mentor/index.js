// CODE HERO Mentor, terminal version.
// The floating character app lives in app/ (start it with Start-Mentor.cmd).
// This version runs in a terminal:  node mentor/index.js   (or Start-Mentor-Terminal.cmd)

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";

import { Mentor } from "./core.js";
import { Teacher } from "./teaching.js";
import { startBridge } from "./bridge.js";
import * as voice from "./voice.js";
import * as voicevox from "./voicevox.js";

const mentor = new Mentor();
const teacher = new Teacher(mentor); // hints, tests and VS Code's teach / guided-session commands
const config = mentor.config;
let voiceOn = config.voice;
let typing = false;      // true while you type a question
let lastSpeech = null;   // promise for the current speech, so --review can wait for it
let voiceStarting = Promise.resolve(false);
let bridge = null;       // lets the VS Code extension connect

// ---------- Terminal colors ----------
const paint = (code) => (text) => `\x1b[${code}m${text}\x1b[0m`;
const color = {
  dim: paint(2), bold: paint(1), red: paint(31), green: paint(32),
  yellow: paint(33), magenta: paint(35), cyan: paint(36),
};
const LEVEL_COLORS = { ok: color.green, warn: color.yellow, error: color.red, dim: color.dim };
const print = (text = "") => console.log(text);

function say(text) {
  if (!voiceOn || !text) return;
  lastSpeech = voiceStarting.then(() => voice.speak(text, config));
}

function readyLine() {
  return config.voiceLanguage === "japanese"
    ? "準備できたよ！一緒にコードを書こう！"
    : `${config.characterName} is ready. Let's code!`;
}

// ---------- Show what the mentor is doing ----------
mentor.on("info", ({ message, level }) => print((LEVEL_COLORS[level] ?? color.dim)(message)));
mentor.on("ready", () => {
  print(color.green("✓ Mentor is ready. Save a file (Ctrl+S) and I'll review it."));
  say(readyLine());
});
mentor.on("job-start", (job) => {
  print();
  print(color.cyan(`── ${job.title} · ${job.model} ──`));
});
mentor.on("loading", () => print(color.dim("(Loading the AI model. After a break, the first answer can take about a minute...)")));
mentor.on("thinking", () => print(color.dim("(Thinking it through...)")));
mentor.on("token", (piece) => process.stdout.write(piece));
mentor.on("job-reset", ({ model }) => print(color.dim(`\n(Groq stopped halfway. ${model} on your laptop starts the answer again.)\n`)));
mentor.on("evidence", ({ status, headline }) => {
  const paintIt = status === "ok" ? color.green : status === "error" || status === "timeout" ? color.red : color.dim;
  print(paintIt(`▶ Checked it: ${headline}`));
});
mentor.on("job-done", (job) => {
  print();
  if (job.implementationCheck) print(job.implementationCheck.ok ? color.green(job.implementationCheck.label) : color.red(job.implementationCheck.label));
  for (const note of job.notes ?? []) print(color.yellow(`🛡 Fact check: ${note}`));
  print(color.dim(`── done in ${job.seconds}s ──`));
  print();
  if (!job.quiet) say(job.summary);
});
mentor.on("job-cancelled", () => print(color.yellow("\n⏹ Cancelled.")));
mentor.on("stopped", () => voice.stop());
mentor.on("job-error", ({ message }) => print(color.red(message)));
mentor.on("countdown", (seconds) => {
  process.stdout.write(color.yellow(`\rScreenshot in ${seconds}... switch to the window you want me to see. `));
  if (seconds === 1) setTimeout(() => print(), 1000);
});
mentor.on("watch-ok", ({ app }) => print(color.dim(`· Looked at your screen (${app}): all good.`)));
mentor.on("terminal", ({ commandLine, exitCode }) => print(color.dim(`⌨ VS Code terminal: ${commandLine} → exit code ${exitCode ?? "?"}`)));
mentor.on("tests", ({ title, result }) => {
  if (!result.ran) return print(color.yellow(`🧪 Tests couldn't run: ${result.error}`));
  print((result.failed ? color.yellow : color.green)(`🧪 ${title}: ${result.passed}/${result.total} tests passing`));
  for (const t of result.tests.filter((x) => !x.ok).slice(0, 3)) print(color.dim(`   ✗ ${t.name}: ${t.message.split("\n")[0]}`));
});
mentor.on("hint", ({ level, levelName, text, source }) => {
  print(color.yellow(`\n💡 Hint ${level}/5 (${levelName}, ${source === "curated" ? "hand-written" : "AI, filtered to this level"}):`));
  print(text);
  print();
});
mentor.on("say", (text) => say(text));
let lastEditorFile = null;
mentor.on("editor", ({ file, problems }) => {
  if (file === lastEditorFile) return; // only say it when you switch files
  lastEditorFile = file;
  print(color.dim(`🔗 VS Code: ${file}${problems?.length ? ` (${problems.length} problem(s))` : ""}`));
});

// ---------- Start ----------
async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--no-voice")) voiceOn = false;

  printBanner();
  if (voiceOn && config.voiceEngine === "voicevox") {
    voiceStarting = voicevox.ensureEngine(config.voicevox, (message) => print(color.dim(message)));
  }

  // One-off mode: node mentor/index.js --review path/to/file.js
  const reviewIndex = args.indexOf("--review");
  if (reviewIndex !== -1) {
    const target = args[reviewIndex + 1];
    if (!target || !fs.existsSync(target)) {
      print(color.red("Usage: node mentor/index.js --review <file>"));
      process.exit(1);
    }
    await startOrExit({ watch: false, warmUp: false });
    await mentor.enqueue({ type: "review", file: path.resolve(target) });
    if (lastSpeech) await lastSpeech;
    voicevox.stopEngine();
    process.exit(0);
  }

  await startOrExit({ watch: true, warmUp: true });
  if (config.vscode.enabled) {
    try {
      bridge = await startBridge(mentor);
      print(color.dim("· Ready for VS Code (install the Kiritan extension to connect)."));
    } catch (err) {
      print(color.yellow(`Couldn't open the VS Code bridge: ${err.message}`));
    }
  }
  setupKeys();
  printHelp();
  voiceStarting.then((ok) => {
    if (ok) print(color.green(`✓ ${config.characterName}'s voice is ready (VOICEVOX).`));
  });
}

async function startOrExit(options) {
  try {
    await mentor.start(options);
  } catch (err) {
    print(color.red(`✗ ${err.message}`));
    voicevox.stopEngine();
    process.exit(1);
  }
}

function printBanner() {
  print();
  print(color.cyan(color.bold("  CODE HERO Mentor")));
  print(color.dim("  Your free, local AI pair programmer"));
  print();
}

function printHelp() {
  print(color.bold("Keys (press them in this window):"));
  print("  a  ask a question          r  review a file again     f  full A–F review (any mode)");
  print("  e  Learning/Engineering    s  screenshot (3 s)        w  screen watch on/off");
  print("  m  everyday/senior model   l  English/Japanese voice  v  voice on/off");
  print("  x  STOP (thinking + talking)                          p  pause auto-review");
  print("  t  run the lesson's tests  n  next hint (💡 more help)  g  show full solution");
  print("  h  show these keys         q  quit");
  print();
}

// ---------- Keyboard shortcuts ----------
function setupKeys() {
  if (!process.stdin.isTTY) {
    print(color.dim("(Keyboard shortcuts are off because this isn't an interactive terminal.)"));
    return;
  }
  process.stdin.setRawMode(true);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (key) => {
    if (typing) return;
    handleKey(key).catch((err) => print(color.red(err.message)));
  });
  process.stdin.resume();
}

async function handleKey(key) {
  if (key === "\u0003") return quit(); // Ctrl+C
  if (key === "G") return teacher.showSolution({ confirmed: true }); // capital G: confirmed

  switch (key.toLowerCase()) {
    case "a": {
      const question = await readQuestion();
      if (question) mentor.ask(question);
      else print(color.dim("· Cancelled."));
      break;
    }
    case "r": mentor.reviewLast(); break;
    case "f": mentor.fullReview(); break;
    case "t": mentor.runTests(); break;
    case "n": teacher.moreHelp(); break;
    case "g": {
      teacher.showSolution();
      if (teacher.state.problem?.needsConfirm) {
        print(color.yellow("You haven't tried a change yet. Trying first is how you learn. Press G (capital) to show it anyway."));
      }
      break;
    }
    case "e": mentor.setReviewMode(mentor.state.reviewMode === "learning" ? "engineering" : "learning"); break;
    case "s": mentor.lookAtScreen({ countdown: 3 }); break;
    case "m": mentor.toggleMode(); break;
    case "w": mentor.setScreenWatch(!mentor.state.screenWatch); break;
    case "l": mentor.setLanguage(config.voiceLanguage === "english" ? "japanese" : "english"); break;
    case "p": mentor.setAutoReview(!mentor.state.autoReview); break;
    case "v":
      voiceOn = !voiceOn;
      if (!voiceOn) voice.stop();
      print(color.dim(`· Voice is ${voiceOn ? "on" : "off"}.`));
      break;
    case "x":
      voice.stop();
      mentor.stop();
      break;
    case "h": printHelp(); break;
    case "q": await quit(); break;
  }
}

async function readQuestion() {
  typing = true;
  process.stdin.setRawMode(false);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try {
    const answer = await rl.question(color.yellow("Your question (Enter to send, empty to cancel): "));
    return answer.trim();
  } finally {
    rl.close();
    process.stdin.setRawMode(true);
    process.stdin.resume();
    typing = false;
  }
}

async function quit() {
  print(color.dim("Bye! Keep coding."));
  voice.stop();
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  voicevox.stopEngine();
  await Promise.allSettled([bridge?.close(), mentor.shutdown()]);
  process.exit(0);
}

process.on("SIGINT", quit);
// Log unexpected problems instead of crashing.
process.on("unhandledRejection", (err) => print(color.red(`Unexpected problem: ${err?.message ?? err}`)));

main();
