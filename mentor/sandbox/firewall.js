// Tier T2 (M0 Step 6, OPTIONAL): Windows Firewall rules for the sandbox's OWN copy of node.exe.
//
// What it adds: the OPERATING SYSTEM blocks network traffic (outbound and inbound) for that copy, underneath the
// JavaScript-level block of no-network.cjs (which is accident prevention only). Your normal Node.js (npm, your own
// projects) isn't affected: the rules name the copy's path (mentor/sandbox/bin/node.exe), not the real node.exe.
// Setting it up needs admin rights ONCE (a UAC prompt you approve). Checking it later doesn't.
// What it does NOT do is MEASURED on the learner's laptop and written in docs/m0-plan.md (Step 6), never assumed.

import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { resolveExecutable } from "../sandbox.js";

export const RULE_OUT = "Kiritan sandbox (T2) - block outbound";
export const RULE_IN = "Kiritan sandbox (T2) - block inbound";
export const NODE_COPY = path.join(import.meta.dirname, "bin", "node.exe");
export const STATE_FILE = path.join(import.meta.dirname, "..", "cache", "sandbox-firewall.json");
const SYSTEM32 = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
const NETSH = path.join(SYSTEM32, "netsh.exe");
const POWERSHELL = path.join(SYSTEM32, "WindowsPowerShell", "v1.0", "powershell.exe");

// ---------- State: did the learner set T2 up on this laptop? (machine-specific, so not in Git) ----------

export function readState(file = STATE_FILE) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function writeState(state, file = STATE_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(state, null, 1)}\n`);
}

// ---------- The copy of node.exe ----------

/**
 * Makes sure the sandbox's copy of node.exe exists and matches the real one (re-copied after a Node update).
 * Returns { path, copied, reason, version }. The firewall rules name this path, so a re-copy keeps them working.
 */
export function ensureNodeCopy({ systemNode = "node", copyPath = NODE_COPY, state = null } = {}) {
  const source = resolveExecutable(systemNode);
  const st = fs.statSync(source);
  const recorded = state?.source;
  let reason = null;
  if (!fs.existsSync(copyPath)) reason = "the copy didn't exist yet";
  else if (fs.statSync(copyPath).size !== st.size) reason = "the copy's size doesn't match the real node.exe";
  else if (recorded && (recorded.size !== st.size || recorded.mtimeMs !== st.mtimeMs)) reason = "Node.js was updated";
  if (reason) {
    fs.mkdirSync(path.dirname(copyPath), { recursive: true });
    const tmp = `${copyPath}.tmp-${process.pid}`;
    fs.copyFileSync(source, tmp);
    fs.renameSync(tmp, copyPath); // fails while a sandboxed run uses the old copy: the caller reports it
  }
  return { path: copyPath, copied: Boolean(reason), reason, source: { path: source, size: st.size, mtimeMs: st.mtimeMs } };
}

// ---------- Reading the rules (no admin needed) ----------

/** netsh "show rule ... verbose" text → [{ name, enabled, direction, action, program }]. English Windows field names. */
export function parseRules(text) {
  const rules = [];
  let current = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const m = raw.match(/^([A-Za-z][A-Za-z ]+?):\s+(.*)$/);
    if (!m) continue;
    const key = m[1].trim().toLowerCase();
    const value = m[2].trim();
    if (key === "rule name") {
      current = { name: value };
      rules.push(current);
    } else if (current && ["enabled", "direction", "action", "program"].includes(key)) {
      current[key] = value;
    }
  }
  return rules;
}

/** What's wrong with one rule (empty = fine). */
export function ruleProblems(rules, { name, direction, program }) {
  const mine = rules.filter((r) => r.name === name);
  if (!mine.length) return [`the rule "${name}" is missing`];
  const problems = [];
  for (const r of mine) {
    if (!/^yes$/i.test(r.enabled ?? "")) problems.push(`"${name}" is turned off`);
    if (!new RegExp(`^${direction}$`, "i").test(r.direction ?? "")) problems.push(`"${name}" has the wrong direction (${r.direction})`);
    if (!/^block$/i.test(r.action ?? "")) problems.push(`"${name}" doesn't block (${r.action})`);
    if (path.resolve(r.program ?? "").toLowerCase() !== path.resolve(program).toLowerCase()) problems.push(`"${name}" points to another program (${r.program})`);
  }
  return problems;
}

function netsh(args) {
  try {
    return execFileSync(NETSH, args, { encoding: "utf8", windowsHide: true, timeout: 10000 });
  } catch (err) {
    return String(err.stdout ?? ""); // "No rules match" exits with 1
  }
}

/** Both rules, read with netsh (no admin). Returns a list of problems (empty = both rules are right). */
export function ruleStatus(program = NODE_COPY) {
  const problems = [];
  for (const [name, direction] of [[RULE_OUT, "Out"], [RULE_IN, "In"]]) {
    problems.push(...ruleProblems(parseRules(netsh(["advfirewall", "firewall", "show", "rule", `name=${name}`, "verbose"])), { name, direction, program }));
  }
  return problems;
}

/** Is the firewall on for every network profile in use right now (yours is "Public")? */
export function firewallOn() {
  const text = netsh(["advfirewall", "show", "currentprofile", "state"]);
  const states = [...text.matchAll(/^State\s+(\w+)/gim)].map((m) => m[1].toUpperCase());
  return states.length > 0 && states.every((s) => s === "ON");
}

/** Self-test checks for T2 (added to the sandbox's own 14). Any problem makes the self-test fail: fail closed. */
export function firewallChecks(program = NODE_COPY) {
  const ruleIssues = ruleStatus(program);
  const on = firewallOn();
  return [
    { name: "the sandbox runs its own copy of node.exe", expect: "present", got: fs.existsSync(program) ? "present" : "missing", ok: fs.existsSync(program) },
    { name: "Windows Firewall is on for the current network", expect: "on", got: on ? "on" : "off", ok: on },
    { name: "firewall rules block that copy (out and in)", expect: "both rules", got: ruleIssues.length ? ruleIssues.join("; ") : "both rules", ok: ruleIssues.length === 0 },
  ];
}

// ---------- Changing the rules (admin: ONE UAC prompt the learner approves) ----------

const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
const encode = (script) => Buffer.from(script, "utf16le").toString("base64");

/**
 * Runs netsh commands in ONE elevated PowerShell (Windows shows a UAC prompt). Resolves { ok, code, declined }.
 * -EncodedCommand isn't a script file, so the execution policy doesn't apply and nothing is weakened.
 */
function runElevated(netshCalls) {
  const inner = [
    "$ErrorActionPreference = 'Continue'",
    ...netshCalls.map(({ args, required }, i) => `& ${psQuote(NETSH)} ${args.map(psQuote).join(" ")} | Out-Null${required ? `; if ($LASTEXITCODE -ne 0) { exit ${10 + i} }` : ""}`),
    "exit 0",
  ].join("\n");
  const outer = [
    "try {",
    `  $p = Start-Process -FilePath ${psQuote(POWERSHELL)} -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encode(inner)}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru`,
    "  exit $p.ExitCode",
    "} catch { exit 1223 }", // 1223 = the UAC prompt was declined (or couldn't be shown)
  ].join("\n");
  return new Promise((resolve) => {
    execFile(POWERSHELL, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encode(outer)], { windowsHide: true, timeout: 120000 }, (err) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ ok: code === 0, code, declined: code === 1223 });
    });
  });
}

const deleteRule = (name) => ({ args: ["advfirewall", "firewall", "delete", "rule", `name=${name}`], required: false });
const addRule = (name, dir, program) => ({
  args: ["advfirewall", "firewall", "add", "rule", `name=${name}`, `dir=${dir}`, "action=block", `program=${program}`, "enable=yes", "profile=any",
    "description=Kiritan (CODE_HERO): the sandbox's own copy of node.exe has no network. Remove: npm run sandbox:firewall -- remove --yes"],
  required: true,
});

/** Creates (or recreates) both rules for `program`. One UAC prompt. */
export function createRules(program = NODE_COPY) {
  return runElevated([deleteRule(RULE_OUT), deleteRule(RULE_IN), addRule(RULE_OUT, "out", program), addRule(RULE_IN, "in", program)]);
}

/** Removes both rules (undo). One UAC prompt. */
export function removeRules() {
  return runElevated([deleteRule(RULE_OUT), deleteRule(RULE_IN)]);
}

// ---------- Measuring what is REALLY blocked (no preload, no permission flags: the OS layer alone) ----------

const MEASURE_PROBE = `
const net = require("net");
const dns = require("dns");
const tcp = (host, port) => new Promise((resolve) => {
  const s = net.connect({ host, port });
  const t = setTimeout(() => { s.destroy(); resolve("no answer (timeout)"); }, 4000);
  s.on("connect", () => { clearTimeout(t); s.destroy(); resolve("connected"); });
  s.on("error", (e) => { clearTimeout(t); resolve("blocked/failed: " + e.code); });
});
(async () => {
  const out = {};
  out.internetTcp = await tcp("1.1.1.1", 443);
  out.localhostTcp = await tcp("127.0.0.1", Number(process.argv[2]));
  out.dnsViaWindows = await new Promise((r) => dns.lookup("example.com", (e) => r(e ? "blocked/failed: " + e.code : "resolved")));
  const resolver = new dns.Resolver({ timeout: 3000, tries: 1 });
  resolver.setServers(["1.1.1.1"]);
  out.dnsDirectUdp = await new Promise((r) => resolver.resolve4("example.com", (e) => r(e ? "blocked/failed: " + e.code : "resolved")));
  console.log(JSON.stringify(out));
})();
`;

/**
 * Runs the same network probe with the REAL node.exe (the control: is there internet at all?) and with the
 * sandbox's copy. It sends a TCP connect to 1.1.1.1:443 and DNS questions for example.com (no data, nothing about you).
 */
export async function measure({ program = NODE_COPY, systemNode = "node" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-t2-measure-"));
  const probe = path.join(dir, "probe.js");
  fs.writeFileSync(probe, MEASURE_PROBE);
  const server = net.createServer((socket) => socket.destroy());
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const runWith = (exe) => new Promise((resolve) => {
    execFile(exe, [probe, String(port)], { cwd: dir, windowsHide: true, timeout: 30000 }, (err, stdout) => {
      try { resolve(JSON.parse(String(stdout).trim().split("\n").at(-1))); } catch { resolve({ error: String(err?.message ?? stdout).slice(0, 200) }); }
    });
  });
  try {
    return { control: await runWith(resolveExecutable(systemNode)), sandboxCopy: await runWith(program), localhostPort: port };
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
