// End-to-end for the Code-with-me card's layout (M1, from Step 0 finding 5), in the real window with a fake AI.
// At the default width (460 px) and at the narrowest the window allows (380 px; Step 0 found the real window at 381):
//   - a new proposal's title AND its Accept button are on screen without scrolling
//   - at the end of the card, nothing is hidden under the pinned buttons
//   - (380 px) a blocked proposal's title, its 🔑 Move it to .env button and its Reject button are on screen too
// Each launch picks its window size with its own window file (possible since the window tests got their own).
// Look at the screenshots after any change to the card: bench/results/e2e-layout-*.png

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { launchApp, check, ROOT, MENTOR } from "./cdp.mjs";
import { startFakeOllama } from "../helpers/fake-ollama.js";
import { startFakeGroq, FAKE_KEY } from "../helpers/fake-groq.js";

const out = path.join(MENTOR, "bench", "results");
const projectDir = path.join(ROOT, "projects", "_e2e-layout");
const BUGGY = "function add(a, b) {\n  return a - b;\n}\n\nmodule.exports = { add };\n";
const FIXED = "function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-layout-e2e-"));
const envFile = path.join(tmp, ".env");
fs.writeFileSync(envFile, `GROQ_API_KEY=${FAKE_KEY}\n`);
fs.rmSync(projectDir, { recursive: true, force: true });

const ollama = await startFakeOllama();
const groq = await startFakeGroq();
// M1 Step 3: code tasks are answered by the LOCAL model (fake Ollama); Groq must get nothing (checked at the end).
ollama.respond = (body) => {
  const prompt = body.messages.at(-1).content;
  if (!/Answer in exactly this format:\nPLAN:/.test(prompt)) return "GOOD: ok.\nFIX: Line 2: check the operator.\nHINT: Look at line 2.\nTEST IT: add(2, 3).\nSAY: Look at line 2.";
  if (prompt.includes("_e2e-layout/keys.js")) {
    const placeholder = prompt.match(/⟦REDACTED:groq-key#\d+⟧/)?.[0] ?? "(no placeholder?)";
    return `PLAN: A clearer start message.\nFILE: projects/_e2e-layout/keys.js\n\`\`\`js\nconst key = "${placeholder}";\nconsole.log("server started");\n\`\`\`\nSAY: Clearer message.`;
  }
  return `PLAN: add used minus, so I changed it to plus.\nFILE: projects/_e2e-layout/math.js\n\`\`\`js\n${FIXED}\`\`\`\nSAY: add adds now.`;
};

let failed = false;
let app = null;

// Is this element fully inside the visible part of the scrolling area?
const onScreen = (selector) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return false;
  const b = el.getBoundingClientRect();
  const c = document.getElementById("content").getBoundingClientRect();
  return b.height > 0 && b.top >= c.top && b.bottom <= c.bottom;
})()`;
const click = (selector) => app.evaluate(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b) throw new Error("missing ${selector}"); b.click(); return true; })()`);
const review = (name) => app.waitFor(`review of ${name}`, `document.getElementById("review-title").textContent.includes(${JSON.stringify(name)}) && !document.getElementById("btn-stop").offsetParent`, 20000);

async function launchAt(width, port) {
  let windowFile = null;
  if (width !== 460) { // 460 is the default size: no window file at all, exactly like a first start
    windowFile = path.join(tmp, `window-${width}.json`);
    fs.writeFileSync(windowFile, JSON.stringify({ x: 100, y: 0, width, height: 800 }));
  }
  app = await launchApp({
    env: { MENTOR_OLLAMA_URL: ollama.url, MENTOR_GROQ_URL: groq.url, MENTOR_ENV_FILE: envFile, MENTOR_NO_BRIDGE: "1", ...(windowFile ? { MENTOR_WINDOW_FILE: windowFile } : {}) },
    port,
  });
  await app.waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 30000);
  const reported = await app.evaluate("window.outerWidth");
  // Windows adds a few pixels of invisible border (460 reports 464 on this laptop).
  check(Math.abs(reported - width) <= 8, `${width} px: the window has the size this test asked for (reports ${reported})`);
}

async function newProposal(width) {
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, "math.js"), BUGGY);
  await review("math.js");
  await app.evaluate(`document.getElementById("code-row").classList.contains("hidden") && document.getElementById("btn-code").click()`);
  await click("#btn-code-fix");
  await app.waitFor("proposal", `!document.getElementById("proposal-panel").classList.contains("hidden") && /Proposed change/.test(document.getElementById("proposal-panel").textContent)`, 15000);
  await app.waitFor("card on screen", `${onScreen("#proposal-panel .p-head")} && ${onScreen("#btn-accept")}`, 3000).catch(() => {});
  check(await app.evaluate(`${onScreen("#proposal-panel .p-head")} && ${onScreen("#btn-accept")}`), `${width} px: the new proposal's title AND its Accept button are on screen without scrolling`);
  await app.screenshot(path.join(out, `e2e-layout-${width}-proposal.png`));
  if (width === 380) {
    // Found in the first screenshots: a 10 px strip of text showed below the pinned buttons, and text showed faintly
    // THROUGH them (95% opaque). The band behind pinned buttons must be solid and reach the bottom edge.
    const pinned = await app.evaluate(`(() => {
      const c = document.getElementById("content"), row = document.querySelector("#proposal-panel > .row");
      const visibleBottom = c.getBoundingClientRect().top + c.clientTop + c.clientHeight;
      const hit = document.elementFromPoint(row.getBoundingClientRect().left + 4, visibleBottom - 3);
      const band = getComputedStyle(row, "::before");
      return { covered: Boolean(hit && (hit === row || row.contains(hit))), band: band.display, background: band.backgroundColor };
    })()`);
    check(pinned.covered, "380 px: the pinned buttons' band reaches the bottom edge of the scrolling area, so no text shows below them");
    check(pinned.band === "block" && /^rgb\(/.test(pinned.background), `380 px: while pinned, the band behind the buttons is solid, so no text shows through (${pinned.band}, ${pinned.background})`);
  }
  // Scroll to the end of the card: the buttons go back to their place under the diff, covering nothing...
  const atEnd = await app.evaluate(`(async () => {
    const panel = document.getElementById("proposal-panel");
    panel.scrollIntoView({ block: "end" });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); // let the pinned state update
    const diffs = panel.querySelectorAll(".diff");
    const row = panel.querySelector(":scope > .row");
    return {
      below: diffs[diffs.length - 1].getBoundingClientRect().bottom <= row.getBoundingClientRect().top + 0.5,
      band: getComputedStyle(row, "::before").display,
      background: getComputedStyle(row).backgroundColor,
    };
  })()`);
  check(atEnd.below, `${width} px: at the end of the card the buttons sit below the diff (nothing hidden under them)`);
  // ...and when nothing is pinned, the card looks exactly as it did before this change (no band).
  check(atEnd.band === "none" && atEnd.background === "rgba(0, 0, 0, 0)", `${width} px: not pinned, the buttons have no band, so the card looks as before (${atEnd.band}, ${atEnd.background})`);
  await click("#btn-reject");
  await app.waitFor("rejected", `/rejected/.test(document.querySelector("#proposal-panel .p-status").textContent)`, 5000);
}

try {
  console.log("Layout e2e (the Code-with-me card at 460 px and 380 px; fake Groq, fake Ollama, no VS Code)");

  // ---- the default width ----
  await launchAt(460, 9263);
  await newProposal(460);
  check(app.pageErrors.length === 0, "460 px: no errors in the window");
  await app.quit();
  app = null;
  fs.rmSync(projectDir, { recursive: true, force: true });

  // ---- the narrowest window ----
  await launchAt(380, 9264);
  await newProposal(380);
  const secretFile = path.join(projectDir, "keys.js");
  const fakeSecret = ["gsk", `${"E2E".repeat(4)}abcdefghijklmnopqrstuvwxyz0123456789`].join("_"); // built at runtime
  fs.writeFileSync(secretFile, `const key = "${fakeSecret}";\nconsole.log("start");\n`);
  await review("keys.js");
  await click("#btn-code-fix");
  await app.waitFor("blocked proposal", `/🔑 blocked/.test(document.getElementById("proposal-panel").textContent)`, 15000);
  const blocked = `${onScreen("#proposal-panel .p-head")} && ${onScreen("#btn-move-env")} && ${onScreen("#btn-reject")}`;
  await app.waitFor("blocked card on screen", blocked, 3000).catch(() => {});
  check(await app.evaluate(blocked), "380 px: a blocked proposal's title, its 🔑 Move it to .env button and its Reject button are on screen without scrolling");
  check(await app.evaluate(`!document.getElementById("btn-accept")`), "380 px: the blocked proposal still has no Accept button");
  await app.screenshot(path.join(out, "e2e-layout-380-blocked.png"));
  await click("#btn-reject");
  check(groq.requests.filter((r) => r.path.endsWith("/chat/completions")).length === 0, "M1 Step 3: Groq received nothing (the proposals were written on this laptop)");
  check(app.pageErrors.length === 0, "380 px: no errors in the window");
  await app.quit();
  app = null;
} catch (err) {
  failed = true;
  console.error(`\n${err.message}`);
  if (app) await app.screenshot(path.join(out, "e2e-layout-failure.png")).catch(() => {});
} finally {
  if (app) await app.quit();
  await groq.close();
  await ollama.close();
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? "\nLayout e2e FAILED" : "\nLayout e2e passed");
process.exit(failed ? 1 : 0);
