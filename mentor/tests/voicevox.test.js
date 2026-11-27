// VOICEVOX engine safety: a remembered process id must never make us kill an unrelated program.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ensureEngine, isEngineProcess, stopEngine } from "../voicevox.js";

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
});
