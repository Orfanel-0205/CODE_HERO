// What the real-VS-Code suite checks about your NORMAL VS Code and Windows, before and after a run, plus change
// notifications during it (M2, 2026-11-30). METADATA ONLY: names, sizes and modification times (fs.statSync,
// fs.readdirSync) and change notifications (fs.watch). It never opens or reads any file's content, in particular not
// your ~/.vscode/argv.json (tests/vscode-launcher.test.js checks this file's code for that).
// Recent items: only names matching the test fixture are kept; your other recent files are never listed or printed.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

export function normalPaths({ home = os.homedir(), env = process.env } = {}) {
  const recent = path.join(env.APPDATA ?? "", "Microsoft", "Windows", "Recent");
  return {
    argv: path.join(home, ".vscode", "argv.json"),
    dotVSCode: path.join(home, ".vscode"),
    extensions: path.join(home, ".vscode", "extensions"),
    profile: path.join(env.APPDATA ?? "", "Code"),
    recent,
    jumpLists: path.join(recent, "CustomDestinations"),
  };
}

/** Size and modification time of one file (or null if it doesn't exist). Never its content. */
export function fileMeta(file) {
  try {
    const s = fs.statSync(file);
    return { size: s.size, mtimeMs: s.mtimeMs };
  } catch {
    return null;
  }
}

/** One line per entry: name, size, modification time. Only entries whose name passes `keep`. */
function listing(dir, keep = () => true) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return ["(absent)"]; }
  return entries.filter((e) => keep(e.name)).map((e) => {
    const m = fileMeta(path.join(dir, e.name));
    return `${e.name}${e.isDirectory() ? "/" : ""} ${m ? `${m.size} ${m.mtimeMs}` : "?"}`;
  }).sort();
}

/** The metadata snapshot. `fixtureName` matches the Recent shortcuts the test could create (hello.js, other.js, the folder). */
export function snapshotNormalVSCode({ fixturePattern, paths = normalPaths() }) {
  return {
    argv: fileMeta(paths.argv),
    dotVSCode: listing(paths.dotVSCode),
    extensions: listing(paths.extensions),
    profile: listing(paths.profile),
    recentFixture: listing(paths.recent, (name) => fixturePattern.test(name)),
    jumpLists: listing(paths.jumpLists),
  };
}

/** Differences between two snapshots: { area: { removed: [...], added: [...] } } (an empty object = no change). */
export function compareNormalVSCode(before, after) {
  const diffs = {};
  for (const key of Object.keys(before)) {
    const a = Array.isArray(before[key]) ? before[key] : [JSON.stringify(before[key])];
    const b = Array.isArray(after[key]) ? after[key] : [JSON.stringify(after[key])];
    const removed = a.filter((x) => !b.includes(x));
    const added = b.filter((x) => !a.includes(x));
    if (removed.length || added.length) diffs[key] = { removed, added };
  }
  return diffs;
}

/** Change notifications while the test runs: your .vscode folder (all of it), fixture-named Recent items, jump lists. */
export function watchNormalVSCode({ fixturePattern, paths = normalPaths() }) {
  const events = { dotVSCode: [], recentFixture: [], jumpLists: [] };
  const problems = [];
  const watchers = [];
  const add = (key, dir, options, keep = () => true) => {
    try {
      watchers.push(fs.watch(dir, options, (type, name) => {
        const n = name ? String(name) : "(unknown)";
        if (keep(n)) events[key].push(`${type} ${n}`);
      }));
    } catch (err) {
      problems.push(`${key}: couldn't watch (${err.code ?? err.message})`);
    }
  };
  add("dotVSCode", paths.dotVSCode, { recursive: true });
  add("recentFixture", paths.recent, {}, (name) => fixturePattern.test(name));
  add("jumpLists", paths.jumpLists, {});
  return {
    events,
    problems,
    stop: () => {
      for (const w of watchers) w.close();
      return { events, problems };
    },
  };
}

/** How many processes of your INSTALLED VS Code are running (by executable path; read-only process list). */
export function normalVSCodeProcesses({ installDir = path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code") } = {}) {
  const script = "@(Get-CimInstance Win32_Process -Filter \"Name = 'Code.exe'\" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($env:KIRITAN_NORMAL_VSCODE_DIR, [System.StringComparison]::OrdinalIgnoreCase) }).Count";
  const out = execFileSync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, KIRITAN_NORMAL_VSCODE_DIR: installDir }, windowsHide: true, encoding: "utf8" });
  return Number(out.trim());
}
