// End-to-end smoke test with the REAL AI (Ollama) and REAL voice (VOICEVOX).
// Checks the existing features still work, replays the print incident for real, and measures PC load.
// Run: node tests/e2e/smoke.e2e.mjs   (close Kiritan first)

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { launchApp, RECORD_SPEECH, check, ROOT, MENTOR, installRecorder, checkNoEditorContext, voiceDiagnostics, fileState, REAL_BRIDGE_FILE } from "./cdp.mjs";
import { HELLO_WITH_PRINT } from "../helpers/incident.js";
import { startRecordingProxy } from "../helpers/recording-proxy.js";
import { loadConfig } from "../../core.js";

// Precondition: this suite needs the REAL local AI. Say so clearly instead of timing out after 3 minutes
// (the M0 baseline on 2026-11-28 first failed with a vague "Timed out waiting for: ready" because of this).
const ollamaUrl = loadConfig().ollamaUrl;
const ollamaUp = await fetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok).catch(() => false);
if (!ollamaUp) {
  console.log("Smoke e2e (real AI + real voice)");
  console.log(`  ✖ Ollama isn't running at ${ollamaUrl}. This suite needs the real local AI: start the Ollama app, then run it again.`);
  process.exit(1);
}

const testDir = path.join(ROOT, "lessons", "_e2e-selftest");
const out = path.join(MENTOR, "bench", "results");
fs.mkdirSync(out, { recursive: true });

// --- PC load sampler: CPU, RAM and VRAM of everything Kiritan uses, every 2 s ---
const samples = [];
const sampleOnce = () => new Promise((resolve) => {
  const ps = "Get-Process electron, run, ollama, 'ollama app', llama-server -ErrorAction SilentlyContinue | Select-Object ProcessName, CPU, WorkingSet64 | ConvertTo-Json -Compress";
  execFile("powershell", ["-NoProfile", "-Command", ps], { windowsHide: true }, (err, stdout) => {
    execFile("nvidia-smi", ["--query-gpu=memory.used,utilization.gpu", "--format=csv,noheader,nounits"], { windowsHide: true }, (gErr, gOut) => {
      let procs = [];
      try { procs = [].concat(JSON.parse(stdout || "[]")); } catch { /* ignore */ }
      const [vramMB, gpuUtil] = gErr ? [null, null] : gOut.trim().split(",").map(Number);
      samples.push({ at: Date.now(), procs, vramMB, gpuUtil });
      resolve();
    });
  });
});
const sampler = setInterval(sampleOnce, 2000);

// The bridge is OFF (this suite never needs VS Code), and the real Ollama is reached through a recording proxy, so
// the test can check that no editor-derived text was sent (bridge isolation, 2026-11-29).
const startedAt = Date.now();
const realBridgeBefore = fileState(REAL_BRIDGE_FILE);
const proxy = await startRecordingProxy(ollamaUrl);
const app = await launchApp({ env: { MENTOR_NO_BRIDGE: "1", MENTOR_OLLAMA_URL: proxy.url }, port: 9242 });
const { evaluate, waitFor } = app;
let failed = false;

try {
  console.log("Smoke e2e (real AI + real voice)");
  await installRecorder(app);
  await waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 180000);
  await evaluate(RECORD_SPEECH);
  await waitFor("portrait", `!document.getElementById("portrait").classList.contains("hidden")`, 60000);
  check(true, "window opened, AI loaded, Kiritan's portrait shown");

  // Review on save, with the REAL incident file.
  fs.mkdirSync(testDir, { recursive: true });
  fs.writeFileSync(path.join(testDir, "hello.js"), HELLO_WITH_PRINT);
  await waitFor("review done", `/Done in/.test(document.getElementById("status").textContent) && document.getElementById("review-title").textContent.includes("_e2e-selftest")`, 120000);
  const evidence = await evaluate(`document.getElementById("evidence").textContent`);
  const evidenceVisible = await evaluate(`!document.getElementById("evidence").classList.contains("hidden") && document.getElementById("evidence").offsetHeight > 0`);
  check(/ReferenceError: print is not defined/.test(evidence) && evidenceVisible, `evidence bar is VISIBLE and shows the real error ("${evidence}")`);
  const review = await evaluate(`document.getElementById("review-body").textContent`);
  check(!/TypeError/.test(review), "the review doesn't invent a TypeError");
  check(/print/i.test(review), "the review talks about print");
  check(!/fixed/i.test(await evaluate(`document.getElementById("bubble").textContent`)), "she doesn't claim it's fixed");
  await waitFor("review summary spoken", `window.__speeches.some((s) => /print|console/i.test(s))`, 60000);
  check(true, `she spoke the review summary ("${(await evaluate("window.__speeches.find((s) => /print|console/i.test(s))")).slice(0, 80)}")`);
  await app.screenshot(path.join(out, "e2e-smoke-review.png"));

  // Full review with the real model.
  await evaluate(`document.getElementById("btn-full").click()`);
  await waitFor("full review done", `document.getElementById("review-title").textContent.startsWith("Full review") && /Done in/.test(document.getElementById("status").textContent)`, 240000);
  const sections = await evaluate(`document.querySelectorAll("#review-body .eng-section").length`);
  const implCheck = await evaluate(`document.querySelector(".impl-check")?.textContent ?? "(no code block)"`);
  check(sections >= 3, `full review shows ${sections} A–F sections`);
  console.log(`  · Kiritan's implementation: ${implCheck}`);
  await app.screenshot(path.join(out, "e2e-smoke-full-review.png"));

  // Today tab + PC load readout.
  await evaluate(`showTab("today")`);
  await waitFor("pc load", `!document.getElementById("pc-load").textContent.includes("measuring")`, 15000);
  console.log(`  · ${await evaluate(`document.getElementById("pc-load").textContent`)}`);
  check(await evaluate(`Number(document.querySelector("#stats .value").textContent)`) >= 1, "Today tab counts the review");

  // Toggles still work.
  const watchOn = await evaluate(`(async () => { applyStatus(await window.mentor.toggleWatch()); return document.getElementById("btn-watch").textContent; })()`);
  await evaluate(`(async () => applyStatus(await window.mentor.toggleWatch()))()`);
  const lang = await evaluate(`(async () => { applyStatus(await window.mentor.toggleLanguage()); return document.getElementById("btn-lang").textContent; })()`);
  await evaluate(`(async () => applyStatus(await window.mentor.toggleLanguage()))()`);
  check(watchOn.includes("on") && lang === "JP", "screen watch and EN/JP toggles still work");

  // Bridge isolation: no VS Code context can reach this test app, and none was sent to the real AI.
  await checkNoEditorContext(app, { devtoolsPort: 9242, aiTexts: proxy.bodies(), realBridgeBefore });
  check(app.pageErrors.length === 0, `no errors inside the window${app.pageErrors.length ? `: ${app.pageErrors.join(" | ")}` : ""}`);
} catch (err) {
  failed = true;
  console.error(`  ✖ ${err.message}`);
} finally {
  // Printed on every run (pass or fail), so a failed run can be compared with passing ones.
  console.log(await voiceDiagnostics(app, { since: startedAt }).catch(() => "  voice diagnostics: unavailable (the window was already closed)"));
  const quitOk = await app.quit();
  await proxy.close();
  clearInterval(sampler);
  fs.rmSync(testDir, { recursive: true, force: true });
  console.log(quitOk ? "  ✔ app quit cleanly" : "  ✖ app had to be killed");
}

// --- PC load summary ---
const cores = (await import("node:os")).cpus().length;
const byName = (s, name) => s.procs.filter((p) => p.ProcessName === name);
const cpuPercent = (name) => {
  const values = [];
  for (let i = 1; i < samples.length; i++) {
    const sum = (s) => byName(s, name).reduce((a, p) => a + (p.CPU ?? 0), 0);
    const seconds = (samples[i].at - samples[i - 1].at) / 1000;
    values.push(Math.max(0, (sum(samples[i]) - sum(samples[i - 1])) / seconds / cores * 100));
  }
  return values;
};
const ramMB = (name) => samples.map((s) => byName(s, name).reduce((a, p) => a + p.WorkingSet64, 0) / 1048576);
const stat = (list) => list.length ? `avg ${(list.reduce((a, b) => a + b, 0) / list.length).toFixed(1)}, peak ${Math.max(...list).toFixed(1)}` : "n/a";
console.log("\nPC load during the test (whole machine = 100% CPU):");
for (const name of ["electron", "run", "ollama", "llama-server"]) {
  if (!samples.some((s) => byName(s, name).length)) continue;
  console.log(`  ${name.padEnd(13)} CPU % ${stat(cpuPercent(name)).padEnd(24)} RAM MB ${stat(ramMB(name))}`);
}
const vram = samples.map((s) => s.vramMB).filter((v) => v != null);
const util = samples.map((s) => s.gpuUtil).filter((v) => v != null);
console.log(`  GPU           VRAM MB ${stat(vram)}   GPU busy % ${stat(util)}`);
process.exit(failed ? 1 : 0);
