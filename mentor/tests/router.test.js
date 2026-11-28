// M1 Step 2: the provider registry, the Ollama adapter and the router.
// Part 1 pins down where EVERY task kind goes today, in every provider state, through the public
// mentor.chooseBrain(). It was written and run against the old core.js BEFORE the router existed, so
// "no behavior change" is measured. Everything is offline: no real provider, no key, no quota.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig, LOCAL_ONLY_KINDS } from "../core.js";
import { chooseRoute, hasImages } from "../providers/router.js";
import { createRegistry } from "../providers/registry.js";
import { createOllama } from "../providers/ollama.js";
import { startFakeOllama } from "./helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "./helpers/fake-groq.js";
import { waitFor } from "./helpers/mentor-setup.js";

// Every task kind that appears in the code today (24, counted in M1 Step 0), plus one that doesn't exist yet.
const KINDS = [
  "code", "pair", "plan", "debug", "teach", "git", "tests", "review", "hint", "gitignore", "fix", "build",
  "write", "watch", "terminal", "step", "screenshot", "quiz", "question", "problem", "guided", "explain",
  "exercise", "debug-read", "a-kind-that-does-not-exist-yet",
];
const SCREEN = new Set(["screenshot", "watch"]);
const TEXT = [{ role: "user", content: "hello" }];
const pick = (route) => ({ cloud: route.cloud, reason: route.reason }); // only today's fields are compared

// A Mentor that's never started (no Ollama, no network). cloud: a stand-in client object, or none.
function mentorWith(t, { cloud = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-router-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = loadConfig({ ollamaUrl: "http://127.0.0.1:9", watchFolders: ["lessons"] }, { file: null });
  return new Mentor({ config, root, logDir: path.join(root, "logs"), envFile: null, deps: cloud ? { cloud } : {} });
}
const standIn = () => ({ provider: "groq", label: "Groq", listModels: async () => [], chat: async () => ({ text: "" }) });

test("routing today: no cloud provider → every kind (screen ones too) stays local with reason no-key", (t) => {
  const m = mentorWith(t);
  for (const kind of KINDS) assert.deepEqual(pick(m.chooseBrain(kind, TEXT)), { cloud: false, reason: "no-key" }, kind);
});

test("routing today: cloud ready → screen kinds stay local, every other kind (even an unknown one) goes to the cloud", (t) => {
  const m = mentorWith(t, { cloud: standIn() });
  assert.deepEqual([...LOCAL_ONLY_KINDS].sort(), ["screenshot", "watch"]);
  for (const kind of KINDS) {
    const expected = SCREEN.has(kind) ? { cloud: false, reason: "screen-text-stays-local" } : { cloud: true, reason: "cloud" };
    assert.deepEqual(pick(m.chooseBrain(kind, TEXT)), expected, kind);
  }
});

test("routing today: images stay local (an images list, or content given as parts)", (t) => {
  const m = mentorWith(t, { cloud: standIn() });
  for (const kind of KINDS.filter((k) => !SCREEN.has(k))) {
    assert.deepEqual(pick(m.chooseBrain(kind, [{ role: "user", content: "look", images: ["iVBORw0KGgo="] }])), { cloud: false, reason: "images-stay-local" }, kind);
    assert.deepEqual(pick(m.chooseBrain(kind, [{ role: "user", content: [{ type: "text", text: "x" }] }])), { cloud: false, reason: "images-stay-local" }, kind);
  }
  assert.deepEqual(pick(m.chooseBrain("question", [{ role: "user", content: "x", images: [] }])), { cloud: true, reason: "cloud" }, "an EMPTY images list isn't an image");
});

test("routing today: cloud paused → cloud-paused; switched off → cloud-off; screen and images are checked first", (t) => {
  const m = mentorWith(t, { cloud: standIn() });
  m.cloudState.pausedUntil = Date.now() + 60_000;
  for (const kind of KINDS) {
    const expected = SCREEN.has(kind) ? { cloud: false, reason: "screen-text-stays-local" } : { cloud: false, reason: "cloud-paused" };
    assert.deepEqual(pick(m.chooseBrain(kind, TEXT)), expected, `paused: ${kind}`);
  }
  assert.deepEqual(pick(m.chooseBrain("question", [{ role: "user", content: "x", images: ["a"] }])), { cloud: false, reason: "images-stay-local" }, "images before the pause");

  m.cloudState.pausedUntil = 0;
  m.cloudState.disabledReason = "The Groq key isn't valid.";
  for (const kind of KINDS) {
    const expected = SCREEN.has(kind) ? { cloud: false, reason: "screen-text-stays-local" } : { cloud: false, reason: "cloud-off" };
    assert.deepEqual(pick(m.chooseBrain(kind, TEXT)), expected, `off: ${kind}`);
  }
  m.cloudState.pausedUntil = Date.now() + 60_000;
  assert.equal(m.chooseBrain("question", TEXT).reason, "cloud-off", "off wins over paused");
});

test("routing today: the label the window shows before a job starts", (t) => {
  const m = mentorWith(t, { cloud: standIn() });
  assert.equal(m.brainLabel(m.chooseBrain("question", TEXT), "gemma3:4b"), "☁ gpt-oss-120b");
  assert.equal(m.brainLabel(m.chooseBrain("watch", TEXT), "gemma3:4b"), "gemma3:4b");
});

// ---------------- Part 2: the new modules (written after the router existed) ----------------

test("router: chooseRoute is a pure function with today's rules, and names the provider", () => {
  const route = (args) => chooseRoute({ messages: TEXT, ...args });
  assert.deepEqual(chooseRoute(), { cloud: false, reason: "no-key", provider: "ollama" }, "no arguments: stay local");
  assert.deepEqual(route({ kind: "review", cloud: "groq", cloudReady: true }), { cloud: true, reason: "cloud", provider: "groq" });
  assert.deepEqual(route({ kind: "watch", cloud: "groq", cloudReady: true }), { cloud: false, reason: "screen-text-stays-local", provider: "ollama" });
  assert.deepEqual(route({ kind: "review", cloud: "groq", cloudReady: false }), { cloud: false, reason: "cloud-paused", provider: "ollama" });
  assert.deepEqual(route({ kind: "review", cloud: "groq", cloudReady: false, cloudOff: true }), { cloud: false, reason: "cloud-off", provider: "ollama" });
  assert.deepEqual(route({ kind: "review", cloud: null, cloudReady: true }), { cloud: false, reason: "no-key", provider: "ollama" });
  assert.equal(hasImages([{ role: "user", content: "x", images: ["a"] }]), true);
  assert.equal(hasImages([{ role: "user", content: [{ type: "text", text: "x" }] }]), true);
  assert.equal(hasImages([{ role: "user", content: "x", images: [] }]), false);
  assert.equal(hasImages(), false);
});

test("router: chooseBrain now also says which provider (callers that read only cloud/reason are unaffected)", (t) => {
  const m = mentorWith(t, { cloud: standIn() });
  assert.equal(m.chooseBrain("review", TEXT).provider, "groq");
  assert.equal(m.chooseBrain("screenshot", TEXT).provider, "ollama");
  assert.equal(mentorWith(t).chooseBrain("review", TEXT).provider, "ollama");
});

function envWith(t, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-registry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, text);
  return file;
}
const configFor = (cloud = {}) => loadConfig({ ollamaUrl: "http://127.0.0.1:9", cloud: { url: "http://127.0.0.1:9/openai/v1", ...cloud } }, { file: null });

test("registry: Ollama is always there; Groq only with a key and cloud.enabled", (t) => {
  const none = createRegistry({ config: configFor() });
  assert.equal(none.local.provider, "ollama");
  assert.equal(none.local.local, true);
  assert.equal(none.cloud, null);
  assert.equal(none.cloudProblem, null);
  assert.deepEqual(none.list().map((p) => p.provider), ["ollama"]);
  assert.equal(none.get("groq"), null);

  const env = envWith(t, `GROQ_API_KEY=${FAKE_KEY}\n`);
  const keyed = createRegistry({ config: configFor(), envFile: env });
  assert.equal(keyed.cloud.provider, "groq");
  assert.equal(keyed.cloud.label, "Groq");
  assert.deepEqual(keyed.list().map((p) => p.provider), ["groq", "ollama"]);
  assert.equal(keyed.get("groq"), keyed.cloud);
  assert.equal(keyed.get("ollama"), keyed.local);
  assert.equal(process.env.GROQ_API_KEY, undefined, "the key never goes into process.env");
  assert.ok(Object.values(keyed.cloud).every((v) => v !== FAKE_KEY), "the key isn't a property of the client (it's inside its closure)");

  assert.equal(createRegistry({ config: configFor({ enabled: false }), envFile: env }).cloud, null, "cloud.enabled: false → no cloud, even with a key");
  assert.equal(createRegistry({ config: configFor(), envFile: envWith(t, "GROQ_API_KEY=your-key-here\n") }).cloud, null, "the example placeholder isn't a key");
  const given = standIn();
  assert.equal(createRegistry({ config: configFor({ enabled: false }), cloudClient: given }).cloud, given, "a ready-made client wins (tests), like deps.cloud did");
});

test("registry: an unknown cloud provider name means NO cloud provider (fail closed), never a silent switch to Groq", (t) => {
  const env = envWith(t, `GROQ_API_KEY=${FAKE_KEY}\n`);
  for (const name of ["openrouter", "__proto__", "constructor", "toString"]) {
    const r = createRegistry({ config: configFor({ provider: name }), envFile: env });
    assert.equal(r.cloud, null, `${name}: no cloud provider`);
    assert.match(r.cloudProblem, new RegExp(`doesn't know \\("${name.replace(/[_]/g, "_")}"\\).*Known: groq`), name);
  }
});

test("Ollama adapter: the same calls as before, to the address in the config (read on every call)", async (t) => {
  const first = await startFakeOllama({ models: ["gemma3:4b"], capabilities: { "gemma3:4b": ["completion", "vision"] } });
  const second = await startFakeOllama({ models: ["llama3.2:latest"] });
  t.after(async () => { await first.close(); await second.close(); });
  let url = first.url;
  const ollama = createOllama({ url: () => url });
  assert.equal(ollama.provider, "ollama");
  assert.deepEqual(await ollama.listModels(), ["gemma3:4b"]);
  assert.deepEqual((await ollama.show("gemma3:4b")).capabilities, ["completion", "vision"]);
  first.respond = () => "GOOD: Local answer.\nSAY: Local.";
  const pieces = [];
  const text = await ollama.chat({ model: "gemma3:4b", messages: TEXT, maxTokens: 300, onToken: (p) => pieces.push(p) });
  assert.equal(text, "GOOD: Local answer.\nSAY: Local.");
  assert.ok(pieces.length > 1, "it streamed");
  const chat = first.requests.find((r) => r.path === "/api/chat");
  assert.equal(chat.body.model, "gemma3:4b");
  assert.equal(chat.body.options.num_predict, 300);
  await ollama.load("gemma3:4b", "5m");
  await ollama.unload("gemma3:4b");
  assert.equal(first.requests.filter((r) => r.path === "/api/generate").length, 2, "load and unload");
  url = second.url; // the config changed: the next call goes to the new address
  assert.deepEqual(await ollama.listModels(), ["llama3.2:latest"]);
});

test("core uses the registry: the providers it built, the same 'no cloud' start, and the unknown provider announced once", async (t) => {
  const fake = await startFakeOllama();
  const groq = await startFakeGroq();
  t.after(async () => { await fake.close(); await groq.close(); });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-router-core-"));
  fs.writeFileSync(path.join(root, "PROGRESS.md"), "**Current phase:** 1 (JavaScript basics)\n");
  const envFile = path.join(root, ".env");
  fs.writeFileSync(envFile, `GROQ_API_KEY=${FAKE_KEY}\n`);
  const config = loadConfig({ ollamaUrl: fake.url, watchFolders: ["lessons"], cloud: { url: groq.url, provider: "mystery" } }, { file: null });
  const m = new Mentor({ config, root, logDir: path.join(root, "logs"), envFile });
  const infos = [];
  m.on("info", (e) => infos.push(e.message));
  const done = [];
  m.on("job-done", (j) => done.push(j));
  // Shut down FIRST (it waits for the sandbox self-test), then delete the folder: on Windows a folder in use can't
  // be deleted (M0 Step 5 lesson; registering the delete first gave EPERM).
  t.after(async () => {
    await m.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await m.start({ watch: false, warmUp: false });
  assert.equal(m.ollama, m.providers.local);
  assert.equal(m.cloud, null, "unknown provider → no cloud");
  assert.equal(infos.filter((s) => /doesn't know \("mystery"\)/.test(s)).length, 1, "said once, at start");
  m.ask("what is a loop?");
  await waitFor(() => done.length === 1, 5000, "answer");
  assert.equal(done[0].brain, "local");
  assert.equal(groq.requests.length, 0, "nothing at all went to the cloud");
});
