// M1 Step 3: the privacy policy (providers/policy.js) and how core.js enforces it.
//   - Which questions may go out as "general", and which stay on this laptop, with the exact reason.
//   - The request shape: nothing may be attached to a general question.
//   - core.js: the opt-in is per question, the preview says where a question goes BEFORE it's sent, the backstop in
//     askAI keeps a wrongly routed request local, and the audit log records labels only.
// Everything is offline: fake Groq and fake Ollama on 127.0.0.1, fake secrets built at runtime.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Mentor, loadConfig } from "../core.js";
import { classifyRequest, contentProblem, generalQuestionProblems, mayReceive, proseSecrets, KNOWN_TASK_KINDS, LIMITS } from "../providers/policy.js";
import { generalQuestionMessages, askMessages } from "../prompts.js";
import { startFakeOllama } from "./helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "./helpers/fake-groq.js";
import { waitFor } from "./helpers/mentor-setup.js";

const CTX = { level: "beginner, 0–1 years of coding", senior: false, characterName: "Kiritan", voiceLanguage: "english" };
const asGeneral = (question, ctx = CTX) => generalQuestionMessages({ question, ctx });
const classify = (question) => classifyRequest({ kind: "general", messages: asGeneral(question), optIn: true });

// Real beginner questions that MUST be allowed out as general questions (one code word or symbol is still a question).
const GENERAL_OK = [
  "what is a loop?",
  "What's the difference between == and ===?",
  "what does console.log() do?",
  "What is the <div> tag for?",
  "How do I store a password safely?",
  "What is package.json for?",
  "Why do we use async and await?",
  "What does {} mean in JavaScript?",
  "Explain closures in simple words, please.",
  "When should I use let instead of var?",
  "What is a REST API?",
  "What does 'return' do in a function?",
];

// Questions that MUST stay on this laptop, with the reason. (A fake key is built at runtime: the M0 rule.)
// Shaped like a real Groq key (gsk_ + letters and digits), so M0's pattern recognizes it.
const fakeGroqKey = () => ["gsk", `${"Q".repeat(4)}abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH`].join("_");
const LOCAL_ONLY = [
  ["```js\nconst a = 1;\n```", "looks-like-code"],
  ["why does let x = 5 fail?", "looks-like-code"],
  ["arr.map(x => x * 2) gives undefined", "looks-like-code"],
  ["if (a === b) {", "looks-like-code"],
  ["x = 5\nprint(x)", "looks-like-code"],
  ["SELECT * FROM users WHERE id = 1", "looks-like-code"],
  ["function add(a, b) { return a + b; }", "looks-like-code"],
  ["what's wrong in C:\\Users\\me\\projects\\shop\\server.js", "file-path"],
  ["what's in src/app.js?", "file-path"],
  ["see https://github.com/me/private-repo", "file-path"],
  ["my server at localhost:3000 crashes", "file-path"],
  ["./start.sh doesn't run", "file-path"],
  ["    at main (C:\\x\\app.js:3:5)", "terminal-output"],
  ["PS C:\\Users\\me> npm start", "terminal-output"],
  ["npm ERR! code ENOENT", "terminal-output"],
  ["app.js:12 TypeError: x is not a function", "terminal-output"],
  [() => `my key is ${fakeGroqKey()} why?`, "secret"],
  ["my password is Bear2027z, why can't I log in?", "secret"],
  ["the api key abc123xyz789 doesn't work", "secret"],
  ["my key is Qx7-unknown-format-value, is it valid?", "secret"],          // a format no pattern knows: the plain-words check
  ["email me at someone@example.com", "personal-data"],
  ["<<<\nconst a = 1;\n>>>", "attachment"],
  ["a ".repeat(1100), "too-long"],
  ["line\n".repeat(40), "too-long"],
];

// Both tables report EVERY wrong row at once: stopping at the first one once hid a second bug (npm ERR!).
test("general questions that must be allowed out (one code word or symbol is still a question)", () => {
  const wrong = GENERAL_OK.map((q) => [q, classify(q)]).filter(([, got]) => got.dataClass !== "general").map(([q, got]) => `${q} → ${got.why}`);
  assert.deepEqual(wrong, []);
});

test("questions that must stay on this laptop, each with its exact reason", () => {
  const wrong = LOCAL_ONLY.map(([q, why]) => {
    const text = typeof q === "function" ? q() : q;
    const got = classify(text);
    return got.dataClass === "private-code" && got.why === why ? null : `${text.slice(0, 50)} → ${got.dataClass}/${got.why} (expected ${why})`;
  }).filter(Boolean);
  assert.deepEqual(wrong, []);
});

test("Kiritan's own general prompt never trips a check (every level, senior, Japanese, any name)", () => {
  for (const senior of [false, true]) {
    for (const voiceLanguage of ["english", "japanese"]) {
      for (const level of ["beginner, 0–1 years of coding", "Phase 3 (Node.js + Express + SQL)", "junior developer"]) {
        const ctx = { level, senior, voiceLanguage, characterName: "東北きりたん (Kiritan)" };
        assert.equal(generalQuestionProblems(asGeneral("what is a loop?", ctx)), null, JSON.stringify(ctx));
      }
    }
  }
});

test("the normal question template (with your file attached) can never pass as a general question", () => {
  const withFile = askMessages({ question: "what is a loop?", fileLabel: "lessons/01/hello.js", numberedCode: '1 | print("hi")', evidenceText: "", ctx: CTX });
  assert.equal(classifyRequest({ kind: "general", messages: withFile, optIn: true }).dataClass, "private-code");
  assert.equal(classifyRequest({ kind: "general", messages: withFile, optIn: true }).why, "attachment");
});

test("the request shape: exactly Kiritan's rules + one plain-text question, nothing attached", () => {
  const [system, user] = asGeneral("what is a loop?");
  assert.equal(generalQuestionProblems([system, user]), null);
  assert.equal(generalQuestionProblems([system, user, { role: "assistant", content: "hi" }]), "unexpected-shape", "an extra role");
  assert.equal(generalQuestionProblems([system, user, user]), "unexpected-shape", "two questions");
  assert.equal(generalQuestionProblems([system]), "unexpected-shape", "no question");
  assert.equal(generalQuestionProblems([system, { ...user, file: "server.js" }]), "attachment", "an extra field");
  assert.equal(generalQuestionProblems([system, { ...user, images: [] }]), "attachment", "an images list, even empty");
  assert.equal(generalQuestionProblems([system, { role: "user", content: [{ type: "text", text: "x" }] }]), "unexpected-shape", "content as parts");
  assert.equal(generalQuestionProblems("not a list"), "unexpected-shape");
  assert.equal(generalQuestionProblems([]), "unexpected-shape");
  assert.equal(generalQuestionProblems([null]), "unexpected-shape");
  assert.equal(generalQuestionProblems([{ role: "system", content: "x" }, { role: "user", content: "y".repeat(LIMITS.userChars + 1) }]), "too-long");
});

test("task kinds: only 'general' with a real opt-in can be general; everything else (and anything broken) is private code", () => {
  for (const kind of KNOWN_TASK_KINDS) {
    if (kind === "screenshot" || kind === "watch") continue;
    assert.deepEqual(classifyRequest({ kind, messages: asGeneral("what is a loop?"), optIn: true }), { dataClass: "private-code", why: "code-task" }, kind);
  }
  assert.deepEqual(classifyRequest({ kind: "brand-new-kind", messages: asGeneral("hi"), optIn: true }), { dataClass: "private-code", why: "unknown-kind" });
  assert.deepEqual(classifyRequest({ kind: "general", messages: asGeneral("hi"), optIn: false }), { dataClass: "private-code", why: "no-opt-in" });
  assert.deepEqual(classifyRequest({ kind: "general", messages: asGeneral("hi"), optIn: 1 }), { dataClass: "private-code", why: "no-opt-in" });
  const exploding = { some() { throw new Error("boom"); } };
  assert.deepEqual(classifyRequest({ kind: "general", messages: exploding, optIn: true }), { dataClass: "private-code", why: "could-not-check" }, "fail closed");
  assert.deepEqual(classifyRequest({ kind: "watch", messages: [], optIn: true }), { dataClass: "screen", why: "screen-text" });
});

test("who may receive what: local gets everything; no-training only general; may-train only if allowed; unknown never", () => {
  for (const dataClass of ["screen", "private-code", "general"]) assert.equal(mayReceive(dataClass, "local"), true, dataClass);
  assert.equal(mayReceive("general", "no-training"), true);
  assert.equal(mayReceive("private-code", "no-training"), false);
  assert.equal(mayReceive("screen", "no-training"), false);
  assert.equal(mayReceive("general", "may-train"), false);
  assert.equal(mayReceive("general", "may-train", { allowMayTrain: true }), true);
  assert.equal(mayReceive("private-code", "may-train", { allowMayTrain: true }), false);
  for (const cls of ["unknown", undefined, "No-Training", ""]) assert.equal(mayReceive("general", cls, { allowMayTrain: true }), false, String(cls));
});

test("secrets written as plain words are found (values with a digit or symbol), ordinary sentences aren't", () => {
  assert.deepEqual(proseSecrets("my password is Bear2027z, help"), ["Bear2027z"]);
  assert.deepEqual(proseSecrets("the api key abc123xyz789 and token: t0k3n-value"), ["abc123xyz789", "t0k3n-value"]);
  assert.deepEqual(proseSecrets("How do I store a password safely? What is a password manager?"), []);
  assert.deepEqual(proseSecrets("my pin 12"), [], "too short to be a real secret");
  assert.equal(contentProblem("how should I rotate API keys?"), null);
});

// ---------------- core.js: the opt-in, the preview, the backstop and the audit ----------------

let ollama;
let groq;
test.before(async () => {
  ollama = await startFakeOllama();
  groq = await startFakeGroq();
});
test.after(async () => {
  await ollama.close();
  await groq.close();
});

async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-policy-"));
  fs.writeFileSync(path.join(root, "PROGRESS.md"), "**Current phase:** 1 (JavaScript basics)\n");
  fs.mkdirSync(path.join(root, "lessons", "01"), { recursive: true });
  fs.writeFileSync(path.join(root, "lessons", "01", "hello.js"), 'const secretPlan = "my private code";\nprint(secretPlan);\n');
  const envFile = path.join(root, ".env");
  fs.writeFileSync(envFile, `GROQ_API_KEY=${FAKE_KEY}\n`);
  groq.requests.length = 0;
  groq.fail = null;
  groq.respond = () => "A loop repeats code.\nSAY: A loop repeats code.";
  ollama.requests.length = 0;
  ollama.respond = () => "GOOD: ok.\nFIX: Nothing.\nHINT: Keep going.\nTEST IT: Try it.\nSAY: Local answer.";
  const config = loadConfig({ ollamaUrl: ollama.url, watchFolders: ["lessons"], cloud: { url: groq.url } }, { file: null });
  const mentor = new Mentor({ config, root, logDir: path.join(root, "logs"), envFile });
  const done = [];
  mentor.on("job-done", (j) => done.push(j));
  await mentor.start({ watch: false, warmUp: false });
  // D1 (M2 Step 1): hello.js was saved this session, so a NORMAL question attaches it (the control below). Before
  // Step 1 Kiritan guessed it as the newest file on disk; that guess no longer exists.
  mentor.state.lastFile = path.join(root, "lessons", "01", "hello.js");
  t.after(async () => {
    await mentor.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const groqChats = () => groq.requests.filter((r) => r.path.endsWith("/chat/completions"));
  const ollamaChats = () => ollama.requests.filter((r) => r.path === "/api/chat");
  const audit = async () => {
    await mentor.audit.flush();
    const dir = path.join(root, "logs", "audit");
    return fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl")).map((n) => fs.readFileSync(path.join(dir, n), "utf8")).join("")
      .split("\n").filter(Boolean).map((l) => JSON.parse(l));
  };
  return { mentor, done, groqChats, ollamaChats, audit };
}

test("core: the opt-in is per question; a general question carries NOTHING from your project; the audit records labels only", async (t) => {
  const { mentor, done, groqChats, ollamaChats, audit } = await setup(t);
  await mentor.ask("what is a loop?");
  assert.equal(done.at(-1).brain, "local", "not marked general: stays local");
  assert.ok(JSON.stringify(ollamaChats().at(-1).body).includes("my private code"), "(the normal question really did attach your file)");
  assert.equal(groqChats().length, 0);

  await mentor.ask("what is a loop?", { general: true });
  assert.equal(done.at(-1).brain, "cloud");
  assert.equal(done.at(-1).model, "☁ gpt-oss-120b");
  const sent = JSON.stringify(groqChats().at(-1).body);
  assert.ok(!sent.includes("my private code") && !sent.includes("hello.js") && !sent.includes("secretPlan"), "nothing from your project went with it");
  assert.deepEqual(groqChats().at(-1).body.messages.map((m) => m.role), ["system", "user"]);

  await mentor.ask("what is a loop?");
  assert.equal(done.at(-1).brain, "local", "the next question is local again: the opt-in doesn't stick");

  const records = await audit();
  const requests = records.filter((r) => r.type === "ai.request").map((r) => r.details ?? r);
  assert.deepEqual(requests.map((r) => [r.provider, r.dataClass, r.privacyClass]), [["ollama", "private-code", "local"], ["groq", "general", "no-training"], ["ollama", "private-code", "local"]]);
  assert.ok(!JSON.stringify(records).includes("what is a loop"), "the audit log never contains the question");
});

test("core: you mark a question general, but it contains code → it stays local, and the block is audited (stage: content-check)", async (t) => {
  const { mentor, done, groqChats, audit } = await setup(t);
  await mentor.ask("why does let total = 0; not work?", { general: true });
  assert.equal(done.at(-1).brain, "local");
  assert.equal(groqChats().length, 0);
  const blocked = (await audit()).filter((r) => r.type === "route.blocked-by-privacy").map((r) => r.details ?? r);
  assert.deepEqual(blocked.map((b) => [b.why, b.stage]), [["looks-like-code", "content-check"]]);
});

test("core backstop: a caller that hands askAI a cloud route for a code task still gets a LOCAL answer (stage: before-sending)", async (t) => {
  const { mentor, groqChats, ollamaChats, audit } = await setup(t);
  const forged = { cloud: true, reason: "cloud", provider: "groq", privacy: "no-training", dataClass: "general", optIn: true };
  const messages = [{ role: "system", content: "Review this." }, { role: "user", content: "const secretPlan = 1;\nconsole.log(secretPlan);" }];
  const answer = await mentor.askAI({ kind: "code", model: "gemma3:4b", messages, route: forged });
  assert.equal(answer.brain, "local");
  assert.equal(groqChats().length, 0, "nothing reached Groq");
  assert.equal(ollamaChats().length, 1);
  const blocked = (await audit()).filter((r) => r.type === "route.blocked-by-privacy").map((r) => r.details ?? r);
  assert.deepEqual(blocked.map((b) => [b.kind, b.why, b.stage]), [["code", "code-task", "before-sending"]]);
});

test("core: the preview says where a question goes BEFORE it's sent, by the same rules (and sends nothing)", async (t) => {
  const { mentor, groqChats, ollamaChats } = await setup(t);
  assert.equal(mentor.previewRoute("what is a loop?").text, "💻 Stays on this laptop (Ollama), with your open file.");
  const out = mentor.previewRoute("what is a loop?", { general: true });
  assert.equal(out.cloud, true);
  assert.match(out.text, /^☁ Goes to Groq \(it doesn't train on your data, but may keep it up to 30 days\)\. Only your question is sent\.$/);
  assert.match(mentor.previewRoute("my password is Bear2027z", { general: true }).text, /looks like a secret/);
  assert.match(mentor.previewRoute("what's in src/app.js?", { general: true }).text, /file path or a link/);
  assert.equal(mentor.previewRoute("", { general: true }).cloud, true, "an empty box with general on: where a general question would go");
  mentor.cloudState.pausedUntil = Date.now() + 60_000;
  assert.match(mentor.previewRoute("what is a loop?", { general: true }).text, /Groq is paused right now/);
  assert.equal(groqChats().length + ollamaChats().length, 0, "a preview never calls any AI");
});
