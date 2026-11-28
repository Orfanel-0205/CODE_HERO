// Tier T2 for the sandbox (M0 Step 6, OPTIONAL). From the CODE_HERO folder in PowerShell:
//   npm.cmd --prefix mentor run sandbox:firewall                       status (changes nothing)
//   npm.cmd --prefix mentor run sandbox:firewall -- setup              what setup WOULD do (a dry run)
//   npm.cmd --prefix mentor run sandbox:firewall -- setup --yes        copy node.exe, ONE UAC prompt for the rules, then measure
//   npm.cmd --prefix mentor run sandbox:firewall -- measure            what the firewall really blocks (control vs copy)
//   npm.cmd --prefix mentor run sandbox:firewall -- remove --yes       undo: ONE UAC prompt removes the rules; T1 stays
// Exit codes: 0 = fine, 1 = a problem (or the UAC prompt was declined).

import fs from "node:fs";

import { NODE_COPY, RULE_IN, RULE_OUT, createRules, ensureNodeCopy, firewallChecks, measure, readState, removeRules, writeState } from "../sandbox/firewall.js";

const [command = "status", ...rest] = process.argv.slice(2);
const yes = rest.includes("--yes");

function printMeasure(m) {
  const rows = [["internetTcp", "TCP to the internet (1.1.1.1:443)"], ["localhostTcp", "TCP to this laptop (127.0.0.1)"], ["dnsViaWindows", "DNS lookup through Windows (svchost)"], ["dnsDirectUdp", "DNS question sent directly (UDP to 1.1.1.1)"]];
  console.log("  What                                        real node.exe (control)     sandbox copy");
  for (const [key, label] of rows) console.log(`  ${label.padEnd(44)}${String(m.control[key] ?? m.control.error).padEnd(28)}${m.sandboxCopy[key] ?? m.sandboxCopy.error}`);
}

function status() {
  const state = readState();
  console.log(state?.enabled ? `T2 is set up (since ${state.setupAt}).` : "T2 is NOT set up: the sandbox uses tier T1 only (Node's permission model + the JavaScript network block).");
  console.log(`Sandbox copy of node.exe: ${fs.existsSync(NODE_COPY) ? NODE_COPY : "not there"}`);
  for (const c of firewallChecks(NODE_COPY)) console.log(`  ${c.ok ? "✓" : "✗"} ${c.name}: ${c.got}`);
  return state?.enabled && firewallChecks(NODE_COPY).some((c) => !c.ok) ? 1 : 0;
}

async function main() {
  switch (command) {
    case "status":
      return status();
    case "setup": {
      if (!yes) {
        console.log("Setup would:");
        console.log(`  1. copy your node.exe to ${NODE_COPY} (about 90 MB; your normal Node.js isn't changed)`);
        console.log(`  2. show ONE Windows UAC prompt to create two firewall rules for that copy only:\n       "${RULE_OUT}" and "${RULE_IN}"`);
        console.log("  3. check the rules, then measure what is really blocked (a TCP connect to 1.1.1.1:443 and DNS questions for example.com)");
        console.log("Run it with:  npm.cmd --prefix mentor run sandbox:firewall -- setup --yes");
        return 0;
      }
      const copy = ensureNodeCopy({ state: readState() });
      console.log(copy.copied ? `✓ Copied node.exe (${copy.reason}).` : "✓ The copy of node.exe is current.");
      console.log("A Windows UAC prompt appears now: approve it to create the two rules (or decline to stop).");
      const result = await createRules(NODE_COPY);
      if (result.declined) {
        console.log("✖ The UAC prompt was declined, so no rules were created. The sandbox keeps using tier T1.");
        return 1;
      }
      if (!result.ok) {
        console.log(`✖ Creating the rules failed (exit ${result.code}). The sandbox keeps using tier T1.`);
        return 1;
      }
      const checks = firewallChecks(NODE_COPY);
      for (const c of checks) console.log(`  ${c.ok ? "✓" : "✗"} ${c.name}: ${c.got}`);
      if (checks.some((c) => !c.ok)) return 1;
      console.log("Measuring what the rules really block (no JavaScript block involved, only the OS)...");
      const measured = await measure({ program: NODE_COPY });
      printMeasure(measured);
      writeState({ enabled: true, program: NODE_COPY, source: copy.source, setupAt: new Date().toISOString(), measured: { control: measured.control, sandboxCopy: measured.sandboxCopy } });
      console.log("✓ T2 is set up. Restart Kiritan: the Today tab will say \"plus a firewall rule for its own node.exe\".");
      return 0;
    }
    case "measure": {
      printMeasure(await measure({ program: NODE_COPY }));
      return 0;
    }
    case "remove": {
      if (!yes) {
        console.log("Remove would show ONE UAC prompt to delete both rules, and switch the sandbox back to tier T1.\nRun it with:  npm.cmd --prefix mentor run sandbox:firewall -- remove --yes");
        return 0;
      }
      const result = await removeRules();
      if (!result.ok) {
        console.log(result.declined ? "✖ The UAC prompt was declined; nothing changed." : `✖ Removing failed (exit ${result.code}).`);
        return 1;
      }
      const state = readState();
      if (state) writeState({ ...state, enabled: false, removedAt: new Date().toISOString() });
      console.log("✓ The rules are gone; the sandbox uses tier T1 again (restart Kiritan).");
      return 0;
    }
    default:
      console.log("Usage: node scripts/sandbox-firewall.mjs status | setup [--yes] | measure | remove [--yes]");
      return 1;
  }
}

try {
  process.exitCode = await main();
} catch (err) {
  console.log(`✖ ${err.message}`);
  process.exitCode = 1;
}
