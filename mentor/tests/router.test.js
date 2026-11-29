// M1 Steps 2–3: the provider registry, the Ollama adapter and the router.
// Part 1 pins down where EVERY task kind goes, in every provider state, through the public mentor.chooseBrain().
// Step 2 wrote it against the old core.js (5/5 passed before the router existed). Step 3 switched the privacy policy
// on, so each test now states the NEW expectation, with the old one noted ("was: ..."). Offline: no key, no quota.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig, LOCAL_ONLY_KINDS } from "../core.js";
import { chooseRoute, hasImages, describeDestination } from "../providers/router.js";
import { generalQuestionMessages } from "../prompts.js";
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
function mentorWith(t, { cloud = null, privacy = undefined } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-router-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = loadConfig({ ollamaUrl: "http://127.0.0.1:9", watchFolders: ["lessons"], ...(privacy ? { privacy } : {}) }, { file: null });
  return new Mentor({ config, root, logDir: path.join(root, "logs"), envFile: null, deps: cloud ? { cloud } : {} });
}
const standIn = (privacy = "no-training") => ({ provider: "groq", label: "Groq", privacy, listModels: async () => [], chat: async () => ({ text: "" }) });
// A real general question, built by the same function Kiritan uses (nothing attached).
const GENERAL = generalQuestionMessages({ question: "what is a loop?", ctx: { level: "beginner", senior: false, characterName: "Kiritan", voiceLanguage: "english" } });
const general = (m) => m.chooseBrain("general", GENERAL, { optIn: true });

test("policy: no cloud provider → screen kinds stay local as screen text, every other kind as private code (was: all 'no-key')", (t) => {
  const m = mentorWith(t);
  for (const kind of KINDS) {
    const expected = SCREEN.has(kind) ? { cloud: false, reason: "screen-text-stays-local" } : { cloud: false, reason: "private-code-stays-local" };
    assert.deepEqual(pick(m.chooseBrain(kind, TEXT)), expected, kind);
  }
  assert.deepEqual(pick(general(m)), { cloud: false, reason: "no-key" }, "a checked general question: no provider to send it to");
});

test("policy: cloud READY → every task kind, even an unknown one, stays local (was: every non-screen kind went to the cloud)", (t) => {
  const m = mentorWith(t, { cloud: standIn() });
  assert.deepEqual([...LOCAL_ONLY_KINDS].sort(), ["screenshot", "watch"]);
  for (const kind of KINDS) {
    const expected = SCREEN.has(kind) ? { cloud: false, reason: "screen-text-stays-local" } : { cloud: false, reason: "private-code-stays-local" };
    assert.deepEqual(pick(m.chooseBrain(kind, TEXT)), expected, kind);
    assert.equal(m.chooseBrain(kind, TEXT, { optIn: true }).cloud, false, `${kind}: opting in doesn't make a code task general`);
  }
  assert.equal(m.chooseBrain("a-kind-that-does-not-exist-yet", TEXT).why, "unknown-kind", "decision 2: unknown kinds are private code");
});

test("policy: only a general question you opted into, with nothing attached, goes to the cloud", (t) => {
  const m = mentorWith(t, { cloud: standIn() });
  assert.deepEqual(pick(general(m)), { cloud: true, reason: "cloud" });
  assert.equal(general(m).dataClass, "general");
  assert.equal(m.chooseBrain("general", GENERAL).why, "no-opt-in", "the same question without your opt-in stays local");
  assert.equal(m.chooseBrain("general", GENERAL, { optIn: "true" }).cloud, false, "only a real true counts as an opt-in");
  const withEmptyImages = [GENERAL[0], { ...GENERAL[1], images: [] }];
  assert.equal(m.chooseBrain("general", withEmptyImages, { optIn: true }).why, "attachment", "anything extra on a message (even an empty images list) fails the shape check");
});

test("policy: images stay local (an images list, or content given as parts), even for a general question", (t) => {
  const m = mentorWith(t, { cloud: standIn() });
  for (const kind of [...KINDS.filter((k) => !SCREEN.has(k)), "general"]) {
    assert.deepEqual(pick(m.chooseBrain(kind, [{ role: "user", content: "look", images: ["iVBORw0KGgo="] }], { optIn: true })), { cloud: false, reason: "images-stay-local" }, kind);
    assert.deepEqual(pick(m.chooseBrain(kind, [{ role: "user", content: [{ type: "text", text: "x" }] }], { optIn: true })), { cloud: false, reason: "images-stay-local" }, kind);
  }
});

test("policy: paused → cloud-paused, off → cloud-off, only for a checked general question; off wins over paused", (t) => {
  const m = mentorWith(t, { cloud: standIn() });
  m.cloudState.pausedUntil = Date.now() + 60_000;
  assert.deepEqual(pick(general(m)), { cloud: false, reason: "cloud-paused" });
  assert.deepEqual(pick(m.chooseBrain("review", TEXT)), { cloud: false, reason: "private-code-stays-local" }, "code: the privacy reason, not the pause");
  m.cloudState.pausedUntil = 0;
  m.cloudState.disabledReason = "The Groq key isn't valid.";
  assert.deepEqual(pick(general(m)), { cloud: false, reason: "cloud-off" });
  m.cloudState.pausedUntil = Date.now() + 60_000;
  assert.equal(general(m).reason, "cloud-off", "off wins over paused");
});

test("policy: the label the window shows before a job starts", (t) => {
  const m = mentorWith(t, { cloud: standIn() });
  assert.equal(m.brainLabel(general(m), "gemma3:4b"), "☁ gpt-oss-120b");
  assert.equal(m.brainLabel(m.chooseBrain("question", TEXT), "gemma3:4b"), "gemma3:4b", "was: ☁ (questions went to Groq)");
  assert.equal(m.brainLabel(m.chooseBrain("watch", TEXT), "gemma3:4b"), "gemma3:4b");
});

test("policy: a cloud client that doesn't declare its privacy class is never used, not even for a general question", (t) => {
  const undeclared = { provider: "groq", label: "Groq", listModels: async () => [], chat: async () => ({ text: "" }) };
  const m = mentorWith(t, { cloud: undeclared });
  assert.deepEqual(pick(general(m)), { cloud: false, reason: "provider-not-allowed" });
});

test("policy (decision 3): a may-train provider only with config.privacy.mayTrainProviders: true, and never for code", (t) => {
  const off = mentorWith(t, { cloud: standIn("may-train") });
  assert.deepEqual(pick(general(off)), { cloud: false, reason: "provider-not-allowed" }, "off by default");
  const on = mentorWith(t, { cloud: standIn("may-train"), privacy: { mayTrainProviders: true } });
  assert.deepEqual(pick(general(on)), { cloud: true, reason: "cloud" }, "only after the learner explicitly allows it");
  assert.equal(on.chooseBrain("review", TEXT).cloud, false, "never for code, even when allowed");
  assert.equal(mentorWith(t, { cloud: standIn("may-train"), privacy: { mayTrainProviders: "yes" } }).chooseBrain("general", GENERAL, { optIn: true }).cloud, false, "only a real true counts");
});

// ---------------- Part 2: the new modules (written after the router existed) ----------------

test("router: chooseRoute is a pure function; it names the provider, the data class and why", () => {
  const route = (args) => chooseRoute({ messages: TEXT, cloud: "groq", cloudPrivacy: "no-training", cloudReady: true, ...args });
  const core = (r) => ({ cloud: r.cloud, reason: r.reason, provider: r.provider, privacy: r.privacy, dataClass: r.dataClass, why: r.why });
  assert.deepEqual(core(chooseRoute()), { cloud: false, reason: "private-code-stays-local", provider: "ollama", privacy: "local", dataClass: "private-code", why: "unknown-kind" }, "no arguments: stay local");
  assert.deepEqual(core(route({ kind: "review" })), { cloud: false, reason: "private-code-stays-local", provider: "ollama", privacy: "local", dataClass: "private-code", why: "code-task" });
  assert.deepEqual(core(route({ kind: "general", messages: GENERAL, optIn: true })), { cloud: true, reason: "cloud", provider: "groq", privacy: "no-training", dataClass: "general", why: "opted-in" });
  assert.deepEqual(core(route({ kind: "watch" })), { cloud: false, reason: "screen-text-stays-local", provider: "ollama", privacy: "local", dataClass: "screen", why: "screen-text" });
  const g = (args) => route({ kind: "general", messages: GENERAL, optIn: true, ...args }).reason;
  assert.equal(g({ cloud: null }), "no-key");
  assert.equal(g({ cloudPrivacy: "unknown" }), "provider-not-allowed");
  assert.equal(g({ cloudPrivacy: "may-train" }), "provider-not-allowed");
  assert.equal(g({ cloudPrivacy: "may-train", allowMayTrain: true }), "cloud");
  assert.equal(g({ cloudReady: false }), "cloud-paused");
  assert.equal(g({ cloudReady: false, cloudOff: true }), "cloud-off");
  assert.equal(hasImages([{ role: "user", content: "x", images: ["a"] }]), true);
  assert.equal(hasImages([{ role: "user", content: [{ type: "text", text: "x" }] }]), true);
  assert.equal(hasImages([{ role: "user", content: "x", images: [] }]), false);
  assert.equal(hasImages(), false);
});

test("router: chooseBrain names the provider (callers that read only cloud/reason are unaffected)", (t) => {
  const m = mentorWith(t, { cloud: standIn() });
  assert.equal(general(m).provider, "groq");
  assert.equal(m.chooseBrain("review", TEXT).provider, "ollama", "was: groq (Step 2, before the policy)");
  assert.equal(m.chooseBrain("screenshot", TEXT).provider, "ollama");
  assert.equal(mentorWith(t).chooseBrain("review", TEXT).provider, "ollama");
});

test("describeDestination: one plain sentence for every decision, shown before anything is sent", () => {
  const say = (route) => describeDestination(route, { cloudLabel: "Groq" }).text;
  assert.equal(say({ cloud: true, privacy: "no-training" }), "☁ Goes to Groq (it doesn't train on your data, but may keep it up to 30 days). Only your question is sent.");
  assert.equal(say({ cloud: false, reason: "private-code-stays-local", why: "no-opt-in" }), "💻 Stays on this laptop (Ollama), with your open file.", "the everyday case: one short line");
  assert.equal(say({ cloud: false, reason: "private-code-stays-local", why: "looks-like-code" }), "💻 Stays on this laptop (Ollama): your question looks like it contains code.");
  assert.equal(say({ cloud: false, reason: "private-code-stays-local", why: "secret" }), "💻 Stays on this laptop (Ollama): your question contains something that looks like a secret.");
  assert.equal(say({ cloud: false, reason: "no-key" }), "💻 Stays on this laptop (Ollama): no cloud provider is set up.");
  assert.equal(say({ cloud: false, reason: "cloud-paused" }), "💻 Stays on this laptop (Ollama): Groq is paused right now (free limit or outage).");
  assert.equal(say({ cloud: false, reason: "screen-text-stays-local" }), "💻 Stays on this laptop (Ollama): screen text never leaves.");
  assert.match(say({ cloud: false, reason: "private-code-stays-local", why: "something-new" }), /can't be shown to be a general question/, "an unknown reason still says it stays local");
  assert.doesNotMatch(say({ cloud: true, privacy: "no-training" }), /private|local|zero retention/i, "never calls a no-training provider private or local");
});

test("describeDestination (M1 Step 6): with Ollama not running, a local route never promises an answer, and a cloud route is unchanged", () => {
  const say = (route) => describeDestination(route, { cloudLabel: "Groq", localAvailable: false }).text;
  for (const route of [{ cloud: false, reason: "private-code-stays-local", why: "no-opt-in" }, { cloud: false, reason: "no-key" }, { cloud: false, reason: "screen-text-stays-local" }]) {
    assert.equal(say(route), "💻 No AI answer: Ollama isn't running (nothing sent).", route.reason);
  }
  assert.match(say({ cloud: true, privacy: "no-training" }), /^☁ Goes to Groq/, "a general question Groq can answer still says so");
  assert.ok(say({ cloud: false, reason: "no-key" }).length <= "💻 Stays on this laptop (Ollama), with your open file.".length, "no longer than the everyday line (a wrapped line shrinks the content area)");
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
