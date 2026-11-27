// End-to-end for Phase 4.5 in the real window: Groq as the main brain (a FAKE Groq, so no key or quota
// is used), the fake Ollama as the backup. Checks the ☁ label, the usage line, and the fallback.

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
const app = await launchApp({
  env: { MENTOR_OLLAMA_URL: ollama.url, MENTOR_GROQ_URL: groq.url, MENTOR_ENV_FILE: envFile, MENTOR_NO_BRIDGE: "1" },
  port: 9248,
});
const { evaluate, waitFor } = app;
const text = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ""`);
const ask = (q) => evaluate(`(() => { document.getElementById("ask-input").value = ${JSON.stringify(q)}; document.getElementById("ask-form").requestSubmit(); return true; })()`);
let failed = false;

try {
  console.log("Cloud e2e (Phase 4.5: Groq main brain + Ollama backup; fake Groq, fake Ollama)");
  await waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 30000);
  check(ollama.requests.filter((r) => r.path === "/api/generate").length === 0, "the local model wasn't preloaded (your GPU stays free)");

  await ask("what is a loop?");
  await waitFor("Groq answer", `/repeats code/.test(document.getElementById("review-body").textContent)`, 10000);
  check((await text("#review-model")) === "☁ gpt-oss-120b", `the answer is labeled with the brain: "${await text("#review-model")}"`);
  check(groq.requests.filter((r) => r.path.endsWith("/chat/completions")).length === 1, "it was answered by Groq");
  check(ollama.requests.filter((r) => r.path === "/api/chat").length === 0, "the local model wasn't needed");
  await evaluate(`document.querySelector('.tabs button[data-tab="today"]').click()`);
  await waitFor("usage line", `/1 request/.test(document.getElementById("cloud-usage").textContent)`, 5000);
  check(/999 of 1,000 requests left/.test(await text("#cloud-usage")), `Today shows Groq usage: "${await text("#cloud-usage")}"`);
  await app.screenshot(path.join(out, "e2e-cloud-today.png"));

  // The free limit runs out: the next answer comes from the laptop, and the window says why.
  groq.fail = { status: 429, retryAfter: "120", message: "Rate limit reached" };
  await evaluate(`document.querySelector('.tabs button[data-tab="review"]').click()`);
  await ask("and what is an array?");
  await waitFor("local answer", `document.getElementById("review-model").textContent === "gemma3:4b" && /Keep going/.test(document.getElementById("review-body").textContent)`, 10000);
  check(true, "the fallback answer came from the local model, and is labeled with it");
  check(!/Fact check/.test(await text("#fact-notes")), "the switch is explained on its own line, not as a 'fact check'");
  await waitFor("fallback note", `/free limit is reached/.test(document.getElementById("fact-notes").textContent)`, 5000);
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
