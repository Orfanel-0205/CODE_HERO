// End-to-end for M0 Step 3 (the audit log) in the real window, with a fake AI:
//   1. A fresh start: the Today tab shows the audit line (checked at start, detection not prevention).
//   2. A TAMPERED log: the failure is visible (red line in Today, a startup message), recording is paused,
//      and the app changes NOTHING: not the log, not the anchor (it never re-anchors by itself).
// Each launch uses its own temporary log and key folders, never mentor/logs or the real key.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { launchApp, check, MENTOR } from "./cdp.mjs";
import { startFakeOllama } from "../helpers/fake-ollama.js";
import { AuditLog, windowsAcl } from "../../audit.js";

const out = path.join(MENTOR, "bench", "results");
const fake = await startFakeOllama();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-audit-e2e-"));
const logDir = path.join(tmp, "logs");
const secureDir = path.join(tmp, "secure");
let failed = false;
let app = null;

const todayLine = (evaluate) => evaluate(`(() => {
  showTab("today");
  const box = document.getElementById("audit-status");
  return { text: box.textContent, visible: !box.classList.contains("hidden") && box.offsetParent !== null, bad: box.classList.contains("bad") };
})()`);

try {
  console.log("Audit e2e (M0 Step 3: the audit log in the window; fake AI)");

  // ---- 1. A fresh start ----
  app = await launchApp({ env: { MENTOR_OLLAMA_URL: fake.url, MENTOR_NO_BRIDGE: "1" }, port: 9252 });
  await app.waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 60000);
  let line = await todayLine(app.evaluate);
  check(line.visible && !line.bad, "the Today tab shows the audit line (not red)");
  check(/🛡 Audit log: \d+ records?, chain checked at start \(detection, not prevention/.test(line.text), `it says what it is and what it isn't: "${line.text.slice(0, 90)}..."`);
  await app.screenshot(path.join(out, "e2e-audit-ok.png"));
  check(app.pageErrors.length === 0, "no errors in the window");
  await app.quit();
  app = null;

  // ---- 2. A tampered log ----
  // Prepared like Kiritan prepares it: the key folder restricted to you + SYSTEM from the start.
  const prepared = new AuditLog({ dir: path.join(logDir, "audit"), secureDir, acl: windowsAcl });
  prepared.open();
  for (let i = 1; i <= 3; i++) await prepared.record("test.event", { i });
  await prepared.flush();
  const segment = path.join(logDir, "audit", "audit-000001.jsonl");
  fs.writeFileSync(segment, fs.readFileSync(segment, "utf8").replace('"i":2', '"i":22'));
  const anchorFile = path.join(secureDir, fs.readdirSync(secureDir).find((n) => n.startsWith("anchor-")));
  const logBefore = fs.readFileSync(segment);
  const anchorBefore = fs.readFileSync(anchorFile);

  app = await launchApp({ env: { MENTOR_OLLAMA_URL: fake.url, MENTOR_NO_BRIDGE: "1", MENTOR_LOG_DIR: logDir, MENTOR_SECURE_DIR: secureDir }, port: 9253 });
  await app.waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 60000);
  line = await todayLine(app.evaluate);
  check(line.visible && line.bad, "a failed check is a RED line in the Today tab");
  check(/Audit check FAILED: line 2 of audit-000001\.jsonl was changed/.test(line.text), "it names the exact line that was changed");
  check(/nothing was re-anchored/.test(line.text) && /audit:reset -- --reason/.test(line.text), "it says nothing was re-anchored, and how to start a new chain on purpose");
  check(!/permissions/.test(line.text), "no permissions warning when the key folder is restricted (like Kiritan creates it)");
  await app.screenshot(path.join(out, "e2e-audit-failed.png"));
  // Use the app a little: an AI answer would normally be recorded.
  await app.evaluate(`window.mentor.ask("what is a variable?")`);
  await app.waitFor("answer", `/Done in/.test(document.getElementById("status").textContent)`, 20000);
  check(app.pageErrors.length === 0, "no errors in the window");
  await app.quit();
  app = null;
  check(fs.readFileSync(segment).equals(logBefore), "recording was paused: the broken log wasn't touched (no new records)");
  check(fs.readFileSync(anchorFile).equals(anchorBefore), "the anchor stayed byte-for-byte the same (never re-anchored)");

  // ---- 3. A key folder that ISN'T restricted (made by hand): a short, readable warning with the fix ----
  const looseSecure = path.join(tmp, "loose-secure");
  fs.mkdirSync(looseSecure); // inherits the Temp folder's permissions
  app = await launchApp({ env: { MENTOR_OLLAMA_URL: fake.url, MENTOR_NO_BRIDGE: "1", MENTOR_LOG_DIR: path.join(tmp, "logs-3"), MENTOR_SECURE_DIR: looseSecure }, port: 9254 });
  await app.waitFor("ready", `/Ready!/.test(document.getElementById("status").textContent)`, 60000);
  line = await todayLine(app.evaluate);
  check(line.bad && /chain checked at start/.test(line.text), "the chain is fine, but the line is red because of the permissions");
  check(/permissions are wider than they should be/.test(line.text) && /audit:acl/.test(line.text), "it says what's wrong and gives the fix command");
  check(line.text.length < 450, `it stays short (${line.text.length} characters, not a list of every account per file)`);
  await app.screenshot(path.join(out, "e2e-audit-acl.png"));
  await app.quit();
  app = null;
} catch (err) {
  failed = true;
  console.error(`  ✖ ${err.message}`);
  if (app) await app.screenshot(path.join(out, "e2e-audit-failure.png")).catch(() => {});
} finally {
  if (app) await app.quit();
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? "\nAudit e2e FAILED" : "\nAudit e2e passed");
process.exit(failed ? 1 : 0);
