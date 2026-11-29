// End-to-end for Groq in the real window, M1 Step 3: Groq answers ONLY general questions you mark "no code" with
// the 🌐 button. A FAKE Groq (no key, no quota) and the fake Ollama, which answers everything that includes your code.
// Checks: the local model is loaded at start; the line under the ask box shows the destination BEFORE sending
// (💻 for a normal question, ☁ for a clean general question, 💻 again when a general question contains code);
// 🌐 turns itself off after each question; the ☁ label, the usage line and the fallback (as before).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { launchApp, check, MENTOR } from "./cdp.mjs";
import { startFakeOllama } from "../helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "../helpers/fake-groq.js";

const out = path.join(MENTOR, "bench", "results");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-cloud-e2e-"));
const envFile = path.join(tmp, ".env");
fs.writeFileSync(envFile, `GROQ_API_KEY=${FAKE_KEY}\n`);

const ollama = await startFakeOllama();
ollama.respond = () => "GOOD: ok.\nFIX: Nothing.\nHINT: Keep going.\nTEST IT: Try it.\nSAY: This came from your laptop.";
const groq = await startFakeGroq();
groq.respond = () => "A loop repeats code. Use `for` when you know how many times.\n\nSAY: A loop repeats code until its condition is false.";
const groqChats = () => groq.requests.filter((r) => r.path.endsWith("/chat/completions")).length;
const localChats = () => ollama.requests.filter((r) => r.path === "/api/chat").length;
const app = await launchApp({
  env: { MENTOR_OLLAMA_URL: ollama.url, MENTOR_GROQ_URL: groq.url, MENTOR_ENV_FILE: envFile, MENTOR_NO_BRIDGE: "1" },
  port: 9248,
});
const { evaluate, waitFor } = app;
const text = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ""`);
const destination = () => evaluate(`(() => { const d = document.getElementById("ask-destination"); return { text: d.textContent, cloud: d.classList.contains("cloud"), visible: d.offsetHeight > 0 }; })()`);
const generalPressed = () => evaluate(`document.getElementById("btn-general").getAttribute("aria-pressed") === "true"`);
const type = (q) => evaluate(`(() => { const i = document.getElementById("ask-input"); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event("input")); return true; })()`);
const submit = () => evaluate(`(() => { document.getElementById("ask-form").requestSubmit(); return true; })()`);
let failed = false;

try {
  console.log("Cloud e2e (M1 Step 3: Groq only for general 'no code' questions; fake Groq, fake Ollama)");
  await waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 30000);
  check(ollama.requests.filter((r) => r.path === "/api/generate").length >= 1, "the local model was loaded at start: it answers everything with your code (was: not preloaded while Groq was the main brain)");

  // ---- A normal question: the line says where it goes BEFORE sending, and it stays on the laptop ----
  await waitFor("destination line", `/Stays on this laptop/.test(document.getElementById("ask-destination").textContent)`, 5000);
  let d = await destination();
  check(d.visible && !d.cloud && d.text === "💻 Stays on this laptop (Ollama), with your open file.", `before sending, the line under the box says a normal question stays here: "${d.text}"`);
  await type("what is a loop?");
  await submit();
  await waitFor("local answer", `document.getElementById("review-model").textContent === "gemma3:4b" && /Keep going/.test(document.getElementById("review-body").textContent)`, 10000);
  check(groqChats() === 0, "a normal question was answered on this laptop, and Groq received nothing");
  const localAfterNormal = localChats();

  // ---- A general question you mark with 🌐: ☁ Groq is shown BEFORE sending ----
  await evaluate(`document.getElementById("btn-general").click()`);
  await type("what is a loop?");
  await waitFor("cloud destination", `document.getElementById("ask-destination").classList.contains("cloud")`, 5000);
  d = await destination();
  check(await generalPressed() && /^☁ Goes to Groq \(it doesn't train on your data, but may keep it up to 30 days\)\. Only your question is sent\.$/.test(d.text), `with 🌐 on, the line shows ☁ Groq and its data policy BEFORE sending: "${d.text}"`);
  await app.screenshot(path.join(out, "e2e-cloud-destination.png"));
  await submit();
  await waitFor("Groq answer", `/repeats code/.test(document.getElementById("review-body").textContent)`, 10000);
  check((await text("#review-model")) === "☁ gpt-oss-120b", `the answer is labeled with the brain: "${await text("#review-model")}"`);
  check(groqChats() === 1 && localChats() === localAfterNormal, "it was answered by Groq, not the local model");
  await waitFor("toggle reset", `document.getElementById("btn-general").getAttribute("aria-pressed") === "false" && /Stays on this laptop/.test(document.getElementById("ask-destination").textContent)`, 5000);
  check(true, "🌐 turned itself off after the question, and the line went back to 💻 (a per-question choice)");
  await evaluate(`document.querySelector('.tabs button[data-tab="today"]').click()`);
  await waitFor("usage line", `/1 request/.test(document.getElementById("cloud-usage").textContent)`, 5000);
  check(/999 of 1,000 requests left/.test(await text("#cloud-usage")), `Today shows Groq usage: "${await text("#cloud-usage")}"`);
  // M1 Step 5: one line per provider, from local counts. The fake Ollama reports its answer length (10 tokens) but
  // not the prompt length, so the prompt part is shown as an ESTIMATE, apart from the reported number.
  const local = await text("#local-usage");
  check(/^💻 Ollama \(gemma3:4b\) today: 1 request · 10 tokens reported by Ollama · ≈\d+ tokens estimated \(not reported\)$/.test(local), `Today shows the laptop's usage, reported and estimated apart: "${local}"`);
  check(/160 tokens reported by Groq/.test(await text("#cloud-usage")) && !/≈/.test(await text("#cloud-usage")), "Groq reported its numbers, so nothing on its line is an estimate");
  await app.screenshot(path.join(out, "e2e-cloud-today.png"));
  await evaluate(`document.querySelector('.tabs button[data-tab="review"]').click()`);

  // ---- 🌐 on, but the question contains code: the line says it stays here, and it does ----
  await evaluate(`document.getElementById("btn-general").click()`);
  await type("why does let total = 0; not work?");
  await waitFor("code stays", `/looks like it contains code/.test(document.getElementById("ask-destination").textContent)`, 5000);
  d = await destination();
  check(!d.cloud && /^💻 Stays on this laptop \(Ollama\): your question looks like it contains code\.$/.test(d.text), `a general question with code: the line says it stays here, BEFORE sending: "${d.text}"`);
  await app.screenshot(path.join(out, "e2e-cloud-destination-code.png"));
  await submit();
  // Wait for THIS question's answer (the label already said gemma3:4b from the first question).
  await waitFor("its answer", `/why does let total/.test(document.getElementById("review-title").textContent) && !document.getElementById("btn-stop").offsetParent && /Keep going/.test(document.getElementById("review-body").textContent)`, 10000);
  check((await text("#review-model")) === "gemma3:4b" && localChats() === localAfterNormal + 1 && groqChats() === 1, "and it really stayed on this laptop: the local model answered it, Groq got nothing more");

  // ---- The free limit runs out: a general question is answered on the laptop, and the window says why ----
  groq.fail = { status: 429, retryAfter: "120", message: "Rate limit reached" };
  await evaluate(`document.getElementById("btn-general").click()`);
  await type("and what is an array?");
  await submit();
  await waitFor("fallback note", `/free limit is reached/.test(document.getElementById("fact-notes").textContent) && document.getElementById("review-model").textContent === "gemma3:4b"`, 10000);
  check(/Keep going/.test(await text("#review-body")), "the fallback answer came from the local model, and is labeled with it");
  check(!/Fact check/.test(await text("#fact-notes")), "the switch is explained on its own line, not as a 'fact check'");
  check(true, `the window explains the switch: "${(await text("#fact-notes")).trim().slice(0, 90)}..."`);
  await app.screenshot(path.join(out, "e2e-cloud-fallback.png"));
  await evaluate(`document.querySelector('.tabs button[data-tab="today"]').click()`);
  await waitFor("paused", `/paused for/.test(document.getElementById("cloud-usage").textContent)`, 5000);
  check(/1 answered on your laptop instead/.test(await text("#cloud-usage")), `Today shows the pause: "${await text("#cloud-usage")}"`);

  check(app.pageErrors.length === 0, `no errors in the window${app.pageErrors.length ? `: ${app.pageErrors.join(" | ")}` : ""}`);
} catch (err) {
  failed = true;
  console.error(`\n${err.message}`);
  await app.screenshot(path.join(out, "e2e-cloud-failure.png")).catch(() => {});
} finally {
  await app.quit();
  await groq.close();
  await ollama.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? "\nCloud e2e FAILED" : "\nCloud e2e passed");
process.exit(failed ? 1 : 0);
