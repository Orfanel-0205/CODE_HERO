// Shared test setup: a fresh Mentor in a temporary CODE_HERO folder, talking to a fake Ollama.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig } from "../../core.js";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(check, timeoutMs = 5000, label = "condition") {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (check()) return;
    await sleep(20);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

export async function makeMentor(t, fake, overrides = {}, deps = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-test-"));
  fs.writeFileSync(path.join(root, "PROGRESS.md"), "**Current phase:** 1 (JavaScript basics)\n");
  fake.chunkDelayMs = 0;
  fake.respond = () => "GOOD: Clear names.\nFIX: Nothing major\nHINT: Keep going.\nTEST IT: Try an empty name.\nSAY: Nice and clear.";
  const config = loadConfig({ ollamaUrl: fake.url, watchFolders: ["lessons"], waitAfterSaveSeconds: 0.2, ...overrides }, { file: null });
  const mentor = new Mentor({ config, root, logDir: path.join(root, "logs"), deps });
  const events = [];
  const emit = mentor.emit.bind(mentor);
  mentor.emit = (type, data) => {
    events.push({ type, data, at: Date.now() });
    return emit(type, data);
  };
  await mentor.start({ watch: false, warmUp: false });
  const write = (rel, code) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, code);
    return file;
  };
  t.after(async () => {
    await mentor.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const done = () => events.filter((e) => e.type === "job-done").map((e) => e.data);
  return { mentor, events, write, root, done };
}
