// The audit log from the command line (M0 Step 3). From the CODE_HERO folder in PowerShell:
//   npm.cmd --prefix mentor run audit:verify                       check the whole chain (changes nothing)
//   npm.cmd --prefix mentor run audit:anchor                       add the current head to docs/audit-witness.md (then commit it)
//   npm.cmd --prefix mentor run audit:reset -- --reason "..."      after a FAILED check only: keep the broken files, start a new chain
//   npm.cmd --prefix mentor run audit:acl                          put the restrictive Windows permissions back
// Exit codes: 0 = fine, 1 = the check FAILED (or the action was refused), 2 = can't check (no key / unreadable key).

import fs from "node:fs";
import path from "node:path";

import { AuditLog, DEFAULT_LOG_DIR, WITNESS_FILE, defaultSecureDir, windowsAcl } from "../audit.js";

const [command = "verify", ...rest] = process.argv.slice(2);
const logDir = path.resolve(process.env.MENTOR_LOG_DIR || DEFAULT_LOG_DIR);
const isRealLog = logDir.toLowerCase() === path.resolve(DEFAULT_LOG_DIR).toLowerCase();
const audit = new AuditLog({
  dir: path.join(logDir, "audit"),
  secureDir: defaultSecureDir() ?? path.join(logDir, ".audit-secure"),
  acl: process.env.NODE_TEST_CONTEXT ? null : windowsAcl,
  witnessFile: process.env.MENTOR_WITNESS_FILE || (isRealLog ? WITNESS_FILE : null),
});
const RESET_HINT = 'When you understand what happened: npm.cmd --prefix mentor run audit:reset -- --reason "what happened"';

function verify() {
  // Read-only: the permissions are only CHECKED here (prepareSecureDir writes nothing when the folder exists).
  if (fs.existsSync(audit.secureDir)) {
    const warning = audit.prepareSecureDir();
    if (warning) console.log(`⚠ ${warning}`);
  }
  const r = audit.verify();
  if (r.state === "empty") {
    console.log("Audit log: no records yet (Kiritan creates the log the first time it starts).");
    return 0;
  }
  if (r.ok) {
    console.log(`✓ Audit log checked: ${r.records} record${r.records === 1 ? "" : "s"}, every one signed and chained; the anchor matches record #${r.head.seq}.`);
    if (r.behindByOne) console.log("· The anchor is one record behind (Kiritan stopped between two writes). Kiritan accepts and records that at its next start.");
    if (r.partialTail) console.log("· The last line is unfinished (a crash while writing). Kiritan moves it to audit/quarantine/ at its next start.");
    console.log("  (Detection, not prevention: this shows the log wasn't changed by someone WITHOUT the key.)");
    return 0;
  }
  console.log(`${r.state === "unverifiable" ? "⚠ Audit log can't be checked" : "✖ Audit check FAILED"}: ${r.problem}`);
  console.log("  Nothing was changed or re-anchored. The files are in mentor/logs/audit/.");
  console.log(`  ${RESET_HINT}`);
  return r.state === "unverifiable" ? 2 : 1;
}

async function main() {
  switch (command) {
    case "verify":
      return verify();
    case "anchor": {
      const head = audit.writeWitness();
      console.log(`✓ Witness added: record #${head.seq}. Commit ${path.relative(process.cwd(), audit.witnessFile)} so the witness lives outside this laptop's log.`);
      return 0;
    }
    case "reset": {
      const at = rest.indexOf("--reason");
      const reason = at >= 0 ? rest.slice(at + 1).join(" ") : "";
      const record = await audit.reset({ reason });
      console.log(`✓ A new audit chain started with record #${record.seq} (audit.reset, with your reason). The old files are kept in mentor/logs/audit/${record.details.keptIn}/.`);
      if (audit.witnessFile) console.log("  The witness file got a reset marker: commit it, so the reset is visible in Git too.");
      console.log("  Restart Kiritan so it picks up the new chain.");
      return 0;
    }
    case "acl": {
      const warning = audit.reapplyAcl();
      console.log(warning ? `⚠ ${warning}` : "✓ The audit key folder allows only you and SYSTEM again.");
      return warning ? 1 : 0;
    }
    default:
      console.log("Usage: node scripts/audit.mjs verify | anchor | reset --reason \"...\" | acl");
      return 1;
  }
}

try {
  process.exitCode = await main();
} catch (err) {
  console.log(`✖ ${err.message}`);
  process.exitCode = 1;
}
