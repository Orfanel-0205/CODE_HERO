// M0 Step 6 (optional T2): the parts of the firewall layer that need NO admin rights.
// Creating the real rules needs a UAC prompt, so that part is measured once on the learner's laptop and
// documented (docs/m0-plan.md, Step 6) instead of being tested here.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { parseRules, ruleProblems, ensureNodeCopy, readState, writeState, firewallOn, ruleStatus, RULE_OUT, RULE_IN } from "../sandbox/firewall.js";
import { Sandbox } from "../sandbox.js";

const SAMPLE = `
Rule Name:                            ${RULE_OUT}
----------------------------------------------------------------------
Enabled:                              Yes
Direction:                            Out
Profiles:                             Domain,Private,Public
Program:                              C:\\Users\\me\\CODE_HERO\\mentor\\sandbox\\bin\\node.exe
Action:                               Block
Ok.
`;

test("netsh rule text is read field by field (English Windows)", () => {
  assert.deepEqual(parseRules(SAMPLE), [{ name: RULE_OUT, enabled: "Yes", direction: "Out", program: "C:\\Users\\me\\CODE_HERO\\mentor\\sandbox\\bin\\node.exe", action: "Block" }]);
  assert.deepEqual(parseRules("\nNo rules match the specified criteria.\n"), []);
});

test("a rule must exist, be on, block, go the right way and name the sandbox's copy", () => {
  const program = "C:\\Users\\me\\CODE_HERO\\mentor\\sandbox\\bin\\node.exe";
  const rules = parseRules(SAMPLE);
  assert.deepEqual(ruleProblems(rules, { name: RULE_OUT, direction: "Out", program }), []);
  assert.deepEqual(ruleProblems(rules, { name: RULE_IN, direction: "In", program }), [`the rule "${RULE_IN}" is missing`]);
  const changed = parseRules(SAMPLE.replace("Enabled:                              Yes", "Enabled:                              No").replace("Block", "Allow").replace("sandbox\\bin\\node.exe", "other.exe"));
  const problems = ruleProblems(changed, { name: RULE_OUT, direction: "Out", program });
  assert.equal(problems.length, 3, problems.join("\n"));
  assert.match(problems.join("\n"), /turned off[\s\S]*doesn't block \(Allow\)[\s\S]*points to another program/);
});

test("the copy of node.exe: made once, kept when nothing changed, re-made after a 'Node update' or tampering", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-t2-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "real-node.exe");
  const copyPath = path.join(dir, "bin", "node.exe");
  fs.writeFileSync(source, "pretend node v1");
  const first = ensureNodeCopy({ systemNode: source, copyPath });
  assert.deepEqual([first.copied, first.reason], [true, "the copy didn't exist yet"]);
  assert.equal(fs.readFileSync(copyPath, "utf8"), "pretend node v1");
  const second = ensureNodeCopy({ systemNode: source, copyPath, state: { source: first.source } });
  assert.equal(second.copied, false, "nothing changed: no 90 MB copy at every start");
  fs.writeFileSync(source, "pretend node v2 (bigger)");
  const third = ensureNodeCopy({ systemNode: source, copyPath, state: { source: first.source } });
  assert.deepEqual([third.copied, fs.readFileSync(copyPath, "utf8")], [true, "pretend node v2 (bigger)"]);
  fs.writeFileSync(copyPath, "tampered");
  assert.equal(ensureNodeCopy({ systemNode: source, copyPath, state: { source: third.source } }).reason, "the copy's size doesn't match the real node.exe");
});

test("the T2 state lives in a local file (machine-specific, not in Git)", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-t2-state-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "cache", "sandbox-firewall.json");
  assert.equal(readState(file), null);
  writeState({ enabled: true, program: "x" }, file);
  assert.deepEqual(readState(file), { enabled: true, program: "x" });
});

test("FAIL CLOSED: if T2 is set up but a firewall check fails, the sandbox runs nothing", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-t2-sbx-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const broken = new Sandbox({ root, extraChecks: () => [{ name: "firewall rules block that copy (out and in)", expect: "both rules", got: `the rule "${RULE_OUT}" is missing`, ok: false }] });
  const result = await broken.selfTest();
  assert.equal(result.ok, false);
  assert.match(result.reason, /firewall rules block that copy \(out and in\) → the rule .* is missing/);
  assert.equal((await broken.run({ args: ["-e", "1"] })).failClosed, true);
  const fine = new Sandbox({ root, extraChecks: async () => [{ name: "extra", expect: "x", got: "x", ok: true }] });
  assert.equal((await fine.selfTest()).ok, true, "passing extra checks don't get in the way");
});

test("reading the REAL firewall needs no admin rights: profile state and rules", { skip: process.platform !== "win32" }, () => {
  assert.equal(typeof firewallOn(), "boolean");
  const missing = ruleStatus("C:\\nowhere\\node.exe");
  assert.ok(missing.every((p) => /missing|another program|turned off|doesn't block|wrong direction/.test(p)), missing.join("; "));
});
