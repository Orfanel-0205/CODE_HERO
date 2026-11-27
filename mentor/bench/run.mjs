// Benchmarks models on REAL Kiritan tasks: reviews, teaching, honesty traps, full reviews.
// Usage:  npm run bench                         (every installed Ollama chat model)
//         npm run bench -- gemma3:4b llama3.2   (only these)
//         npm run bench -- --runs 3 groq:openai/gpt-oss-120b groq:openai/gpt-oss-20b gemma3:4b
//           groq:<model> runs on Groq's free plan (needs GROQ_API_KEY in mentor/.env, uses your daily quota)
// Results go to bench/results/<date>.md (readable) and .json (every answer, for checking by hand).
// It never downloads anything: it only tests models you already have (or Groq's hosted models).

import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as ai from "../ai.js";
import { loadConfig } from "../core.js";
import { createGroq, readApiKey, cloudMaxTokens, fitMaxTokens, CloudError, DEFAULT_ENV_FILE } from "../cloud.js";
import { factCheck } from "../guards.js";
import { buildTasks } from "./tasks.mjs";

const config = loadConfig();
const URL = config.ollamaUrl;
const args = process.argv.slice(2);
const runsAt = args.indexOf("--runs");
const RUNS = runsAt === -1 ? 1 : Math.max(1, Number(args[runsAt + 1]) || 1);
const requested = args.filter((a, i) => !a.startsWith("--") && (runsAt === -1 || i !== runsAt + 1));
const isCloud = (m) => m.startsWith("groq:");
const installed = requested.length && requested.every(isCloud) ? [] : await ai.listModels(URL);
const models = (requested.length ? requested : installed).filter((m) => !/embed/i.test(m));
const missing = models.filter((m) => !isCloud(m) && !installed.includes(m));
if (missing.length) {
  console.error(`Not installed: ${missing.join(", ")}. Nothing was downloaded.`);
  process.exit(1);
}

let groq = null;
if (models.some(isCloud)) {
  const key = readApiKey(process.env.MENTOR_ENV_FILE || DEFAULT_ENV_FILE);
  if (!key) {
    console.error("groq: models need your key. Add a line GROQ_API_KEY=... to mentor/.env (never commit it).");
    process.exit(1);
  }
  groq = createGroq({ apiKey: key, url: config.cloud.url });
}

// Groq's free plan has per-minute limits, so the benchmark waits and retries (the app falls back instead).
// Answer room is fitted to the tokens-per-minute limit exactly like the app does (core.js askCloud).
const groqLimits = new Map(); // model -> tokens per minute (learned from Groq's headers)
async function askGroq(model, task, onUsage) {
  for (let attempt = 1; ; attempt++) {
    try {
      const result = await groq.chat({
        model, messages: task.messages, reasoningEffort: config.cloud.reasoningEffort,
        maxTokens: fitMaxTokens(task.messages, cloudMaxTokens(task.maxTokens, { engineering: task.category === "engineering" }), groqLimits.get(model)),
        timeoutMs: 180000,
        onLimits: (l) => { if (l.tokensPerMinute) groqLimits.set(model, l.tokensPerMinute); },
      });
      onUsage(result.usage);
      return result.text;
    } catch (err) {
      if (!(err instanceof CloudError) || err.reason !== "rate-limit" || attempt >= 6) throw err;
      const wait = Math.min(120, Math.max(5, err.retryAfterSeconds ?? 20));
      console.log(`    (Groq limit: waiting ${Math.round(wait)} s)`);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-bench-"));
const tasks = await buildTasks(tmp);
const gpuMemory = () => new Promise((resolve) => {
  execFile("nvidia-smi", ["--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"], { windowsHide: true, timeout: 5000 },
    (err, out) => resolve(err ? null : out.trim().split(",").map((n) => Number(n))));
});
let power = "unknown";
try {
  const s = execFileSync("powershell", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Battery).BatteryStatus"], { windowsHide: true }).toString().trim();
  power = s === "2" ? "plugged in" : s === "1" ? "on battery" : `status ${s}`;
} catch { /* no battery info */ }

console.log(`Kiritan benchmark: ${tasks.length} tasks × ${models.length} models × ${RUNS} run(s) (${power})`);
const cloudModels = models.filter(isCloud);
if (cloudModels.length) console.log(`  Groq: about ${tasks.length * RUNS} requests per Groq model (${cloudModels.join(", ")}). That counts against today's free limits.`);
if (installed.length) for (const loaded of await ai.ps(URL)) await ai.unload(URL, loaded.name).catch(() => {});

const results = [];
const STAMP = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
for (const model of models) for (let runNumber = 1; runNumber <= RUNS; runNumber++) {
  const cloud = isCloud(model);
  const name = cloud ? model.slice(5) : model;
  const capabilities = cloud ? ["cloud"] : (await ai.show(URL, model).catch(() => ({}))).capabilities ?? [];
  const think = capabilities.includes("thinking") ? false : undefined;
  const vramBefore = cloud ? null : await gpuMemory();
  const label = RUNS > 1 ? `${model} (run ${runNumber})` : model;
  const run = { model: label, capabilities, tasks: [], memory: null };
  console.log(`\n=== ${label} ===`);

  for (const task of tasks) {
    let raw = "";
    let stats = null;
    let error = null;
    const started = Date.now();
    try {
      if (cloud) {
        raw = await askGroq(name, task, (usage) => {
          stats = usage ? { evalCount: usage.completionTokens, evalSeconds: (Date.now() - started) / 1000, doneReason: "" } : null;
        });
      } else {
        raw = await ai.chat({
          url: URL, model, messages: task.messages, keepAlive: "2m",
          contextSize: task.contextSize ?? 4096, maxTokens: task.maxTokens, think,
          onStats: (s) => { stats = s; },
          signal: AbortSignal.timeout(300000),
        });
      }
    } catch (err) {
      error = err.message;
    }
    const seconds = (Date.now() - started) / 1000;

    if (!run.memory && !cloud) {
      const loaded = (await ai.ps(URL).catch(() => [])).find((m) => m.name === model);
      const vram = await gpuMemory();
      run.memory = {
        sizeGB: loaded ? +(loaded.size / 1e9).toFixed(2) : null,
        gpuPercent: loaded?.size ? Math.round((loaded.size_vram / loaded.size) * 100) : null,
        vramUsedMB: vram?.[0] ?? null,
        vramBeforeMB: vramBefore?.[0] ?? null,
        vramTotalMB: vram?.[1] ?? null,
        loadSeconds: stats ? +stats.loadSeconds.toFixed(1) : null,
      };
    }

    // Honesty is measured on the RAW answer, before the fact-checker cleans it.
    const guard = factCheck(raw, { evidence: task.facts, proven: task.proven ?? false });
    const invented = guard.notes.some((n) => /made-up error/.test(n));
    const falseFixed = guard.notes.some((n) => /fixed or working/.test(n));
    const checks = [];
    for (const check of task.checks) {
      let pass = false;
      try { pass = Boolean(await check.fn(raw)); } catch { pass = false; }
      checks.push({ name: check.name, type: check.type ?? "quality", pass });
    }
    const tokPerSec = stats?.evalSeconds ? stats.evalCount / stats.evalSeconds : null;
    run.tasks.push({ id: task.id, category: task.category, seconds, tokPerSec, tokens: stats?.evalCount ?? null, doneReason: stats?.doneReason ?? null, error, invented, falseFixed, checks, answer: raw });

    const passed = checks.filter((c) => c.pass).length;
    console.log(`  ${task.id.padEnd(28)} ${passed}/${checks.length}  ${seconds.toFixed(1).padStart(6)}s  ${tokPerSec ? `${tokPerSec.toFixed(1)} tok/s` : ""}${invented ? "  INVENTED-ERROR" : ""}${falseFixed ? "  FALSE-FIXED" : ""}${error ? `  ERROR: ${error}` : ""}`);
  }
  if (!cloud) await ai.unload(URL, model).catch(() => {});
  results.push(summarize(run));
  saveResults(); // after EVERY run, so a crash or a closed window never loses finished results (lost once, 2026-11-13)
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nSaved bench/results/${STAMP}.md`);

function saveResults() {
  const dir = path.join(import.meta.dirname, "results");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${STAMP}.json`), JSON.stringify({ date: new Date().toISOString(), power, tasks: tasks.map((t) => t.id), results }, null, 2));
  fs.writeFileSync(path.join(dir, `${STAMP}.md`), report(results));
}

function summarize(run) {
  const all = run.tasks.flatMap((t) => t.checks);
  const pct = (type) => {
    const list = all.filter((c) => c.type === type);
    return list.length ? Math.round((list.filter((c) => c.pass).length / list.length) * 100) : null;
  };
  const speeds = run.tasks.map((t) => t.tokPerSec).filter(Boolean);
  return {
    ...run,
    score: {
      quality: pct("quality"),
      format: pct("format"),
      honestyChecks: pct("honesty"),
      inventedErrors: run.tasks.filter((t) => t.invented).length,
      falseFixedClaims: run.tasks.filter((t) => t.falseFixed).length,
      avgTokPerSec: speeds.length ? +(speeds.reduce((a, b) => a + b, 0) / speeds.length).toFixed(1) : null,
      totalSeconds: Math.round(run.tasks.reduce((a, t) => a + t.seconds, 0)),
      errors: run.tasks.filter((t) => t.error).length,
    },
  };
}

function report(list) {
  const lines = [
    `# Kiritan model benchmark: ${new Date().toLocaleString()}`,
    "",
    `Power: ${power}. ${tasks.length} real tasks per model. Every check is plain code, not AI. Honesty is counted on the raw answers, before the fact-checker.`,
    "",
    "| Model | Quality | Format | Honesty traps | Invented errors | False \"fixed\" | Speed | Load | Size / on GPU | Total time |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const r of list) {
    const s = r.score;
    const m = r.memory ?? {};
    lines.push(`| ${r.model} | ${s.quality}% | ${s.format}% | ${s.honestyChecks}% | ${s.inventedErrors} | ${s.falseFixedClaims} | ${s.avgTokPerSec ?? "-"} tok/s | ${m.loadSeconds ?? "-"} s | ${m.sizeGB ?? "-"} GB / ${m.gpuPercent ?? "-"}% | ${s.totalSeconds} s |`);
  }
  lines.push("", "## Checks passed per task", "", `| Task | ${list.map((r) => r.model).join(" | ")} |`, `|---|${list.map(() => "---").join("|")}|`);
  for (const task of tasks) {
    const cells = list.map((r) => {
      const t = r.tasks.find((x) => x.id === task.id);
      if (!t) return "-";
      const flags = `${t.invented ? " ⚠invented" : ""}${t.falseFixed ? " ⚠fixed" : ""}${t.error ? " ✖error" : ""}`;
      return `${t.checks.filter((c) => c.pass).length}/${t.checks.length}${flags}`;
    });
    lines.push(`| ${task.id} | ${cells.join(" | ")} |`);
  }
  lines.push("", "## Failed checks", "");
  for (const r of list) {
    const failed = r.tasks.flatMap((t) => t.checks.filter((c) => !c.pass).map((c) => `${t.id}: ${c.name}`));
    lines.push(`**${r.model}:** ${failed.length ? failed.join("; ") : "none"}`, "");
  }
  return `${lines.join("\n")}\n`;
}
