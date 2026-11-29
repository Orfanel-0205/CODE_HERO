// VOICEVOX engine safety: a remembered process id must never make us kill an unrelated program.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import http from "node:http";

import { ensureEngine, isEngineProcess, stopEngine, parseEngineDevice, engineDiagnostics } from "../voicevox.js";

// The engine's own startup lines, as measured on this laptop on 2026-11-29 (GPU flag, and no flag).
const STAMP = "2026-11-29T21:20:35.478503+08:00  INFO voicevox_core::synthesizer:";
const GPU_LOG = [
  `${STAMP} 検出されたGPU (DirectMLにはGPU 0が使われます):`,
  `${STAMP}   GPU 0: "NVIDIA GeForce RTX 4050 Laptop GPU" (5.78 GiB)`,
  `${STAMP}   GPU 1: "Intel(R) UHD Graphics" (128 MiB)`,
  `${STAMP}   GPU 2: "Microsoft Basic Render Driver" (0 B)`,
  `${STAMP} GPUをテストします:`,
  `${STAMP}   * CUDA (device_id=0): 現在ロードされているONNX Runtimeでは利用できません`,
  `${STAMP}   * DirectML (device_id=0): OK`,
  `${STAMP} DirectML (device_id=0)を利用します`,
].join("\n");
const CPU_LOG = [
  `${STAMP} 検出されたGPU (DirectMLにはGPU 0が使われます):`,
  `${STAMP}   GPU 0: "NVIDIA GeForce RTX 4050 Laptop GPU" (5.78 GiB)`,
  `${STAMP} CPUを利用します`,
].join("\n");

test("voice diagnostics: the engine's own device lines are read (GPU and CPU mode, as measured); unknown stays unknown", () => {
  const gpu = parseEngineDevice(GPU_LOG);
  assert.equal(gpu.device, "DirectML (device_id=0)");
  assert.equal(gpu.adapter, "NVIDIA GeForce RTX 4050 Laptop GPU");
  const igpu = parseEngineDevice(GPU_LOG.replace("DirectMLにはGPU 0", "DirectMLにはGPU 1"));
  assert.equal(igpu.adapter, "Intel(R) UHD Graphics", "if DirectML picks another adapter, that's what is reported");
  const cpu = parseEngineDevice(CPU_LOG);
  assert.equal(cpu.device, "CPU");
  assert.equal(cpu.adapter, null);
  assert.deepEqual(parseEngineDevice(""), { device: null, adapter: null, lines: [] });
  assert.ok(gpu.lines.every((l) => l.length <= 160 && !/2026-11-29T/.test(l)), "kept short, without timestamps");
});

test("voice diagnostics: an engine this app didn't start is labeled 'unavailable', never guessed", async (t) => {
  const fakeEngine = http.createServer((req, res) => { res.writeHead(200); res.end('"0.0.0"'); });
  await new Promise((resolve) => fakeEngine.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => fakeEngine.close(() => resolve())));
  assert.equal(await ensureEngine({ url: `http://127.0.0.1:${fakeEngine.address().port}`, autoStart: true }, () => {}), true);
  const d = engineDiagnostics();
  assert.equal(d.startedByApp, false);
  assert.match(d.device, /^unavailable/);
  assert.equal(d.readyAfterMs, null);
  assert.match(d.note, /already running/);
});

test("isEngineProcess only recognizes the VOICEVOX engine (run.exe)", () => {
  assert.equal(isEngineProcess(process.pid), false, "this test's own node.exe is not the engine");
  assert.equal(isEngineProcess(999999), false, "a process that doesn't exist");
});

test("a stale pid file pointing at another program is ignored and cleaned up, never killed", async () => {
  const pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-vv-")), "voicevox-engine.pid");
  fs.writeFileSync(pidFile, String(process.pid)); // pretend our own process is the "old engine"
  const vv = { url: "http://127.0.0.1:9", autoStart: false };
  const ready = await ensureEngine(vv, () => {}, { pidFile });
  assert.equal(ready, false);
  assert.equal(fs.existsSync(pidFile), false, "the stale pid file was removed");
  stopEngine(); // must not throw, and must not kill this process
  assert.ok(true, "still alive");
  assert.match(engineDiagnostics().note, /auto-start is off/, "(the diagnostics say exactly why there's no engine)");
});
