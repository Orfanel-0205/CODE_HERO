// Regression (2026-11-29): a window test that crashes right after launch must not leave the app running or its temp
// folder behind. Measured before the fix in cdp.mjs: the folder stayed 3 of 3 times (the main process was killed but
// Electron's helpers still held the folder, and the delete failed with EPERM after 20 ms without retrying). The fix:
// kill the whole process tree, then retry the delete for up to 5 s.
// Not verified here: a real console Ctrl+C. Windows can't send one to a script from another script; that path calls
// the same cleanup function.
// Run: node tests/e2e/cleanup.e2e.mjs   (close Kiritan first)

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { check } from "./cdp.mjs";

const fixture = path.join(import.meta.dirname, "fixtures", "crash-after-launch.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-cleanup-e2e-"));
const electronCount = () => (execFileSync("tasklist", ["/FI", "IMAGENAME eq electron.exe", "/FO", "CSV", "/NH"], { windowsHide: true }).toString().match(/electron\.exe/gi) ?? []).length;
const alive = (pid) => execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { windowsHide: true }).toString().includes(`"${pid}"`);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
let failed = false;

try {
  console.log("Cleanup e2e (a window test that crashes right after launch leaves nothing behind)");
  for (const round of [1, 2]) {
    const infoFile = path.join(tmp, `crash-${round}.json`);
    const r = spawnSync(process.execPath, [fixture, infoFile, String(9271 + round)], { env, encoding: "utf8", timeout: 120000, windowsHide: true });
    check(r.status === 1 && /deliberate crash right after launch/.test(r.stderr), `round ${round}: the test script crashed right after launch, as intended (exit code ${r.status})`);
    const { logDir, pid } = JSON.parse(fs.readFileSync(infoFile, "utf8"));
    check(!fs.existsSync(logDir), `round ${round}: its temp folder was deleted`);
    check(!alive(pid) && electronCount() === 0, `round ${round}: the app and its helper processes were closed`);
  }
  console.log("  · not verified: a real console Ctrl+C (it calls the same cleanup function)");
} catch (err) {
  failed = true;
  console.error(`  ✖ ${err.message}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
