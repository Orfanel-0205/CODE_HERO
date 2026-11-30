// A DEDICATED, PORTABLE VS Code for the real-VS-Code suite (M2, 2026-11-30).
//
// Why portable: your installed VS Code can't run in portable mode (its product.json has "target": "user"). Started
// from it, even with its own --user-data-dir, the test instance wrote your real ~/.vscode/argv.json (measured
// 2026-11-30 11:14:07), and by VS Code's own code it also updates the taskbar jump list and Windows Recent items. The
// official ZIP copy in mentor/tools/vscode-test (npm run setup:vscode-test) has no "target", so with VSCODE_PORTABLE
// it keeps argv.json, logs and temp files in this run's own folder and skips the jump list, Recent items and the
// vscode:// link handler (VS Code 1.148.0's main process: each is guarded by `isPortable`).
//
// Every run gets its own temporary folder with: portable/ (VSCODE_PORTABLE, so argv.json lands there), user/
// (--user-data-dir), extensions/ (--extensions-dir) and home/ (USERPROFILE and HOME, a second layer: even a failed
// portable mode couldn't reach your real home's .vscode). The copy and every path are checked BEFORE the process is
// created; after it starts, the run is accepted only once VS Code has created argv.json in this run's portable folder
// (it creates argv.json wherever its argv location is), otherwise the instance is killed and the run fails.
// It still finds the TEST app through KIRITAN_BRIDGE_FILE (bridge isolation, 2026-11-29).

import { execFileSync, spawn as nodeSpawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  PINNED, TARGET_ROOT, MARKER_FILE, installDirFor, findProductJson, checkProduct, readSignature, evaluateSignature,
} from "../../scripts/setup-vscode-test.mjs";

const MENTOR = path.resolve(import.meta.dirname, "..", "..");
export const EXTENSION_DIR = path.resolve(MENTOR, "..", "kiritan-vscode");
/** The ONLY VS Code this launcher starts: the verified portable copy. There is no other program and no fallback. */
export const PORTABLE_ROOT = installDirFor(TARGET_ROOT, PINNED);
export const ARGV_TIMEOUT_MS = 20_000;
const CMD_EXE = "C:\\Windows\\System32\\cmd.exe";
const TASKKILL_EXE = "C:\\Windows\\System32\\taskkill.exe";
const REAL_HOME = os.homedir(); // this test process's own (real) home; the child gets a different one

// Settings for the throwaway profile: no trust prompt (it would turn the extension off in Restricted Mode), no
// welcome page, no updates, no telemetry, nothing restored from a previous session.
export const TEST_SETTINGS = {
  "security.workspace.trust.enabled": false,
  "workbench.startupEditor": "none",
  "window.restoreWindows": "none",
  "update.mode": "none",
  "extensions.autoUpdate": false,
  "extensions.autoCheckUpdates": false,
  "telemetry.telemetryLevel": "off", // harmless now: it only updates the argv.json in this run's portable folder
  "workbench.enableExperiments": false,
  "workbench.tips.enabled": false,
  // The test workspace sits inside the learner's CODE_HERO repository: the test instance must not run Git on it.
  "git.enabled": false,
  "git.autoRepositoryDetection": false,
  "git.openRepositoryInParentFolders": "never",
};

export class IsolationError extends Error {
  constructor(message) {
    super(`Refusing to start the test VS Code: ${message}`);
    this.name = "IsolationError";
  }
}
const refuse = (message) => { throw new IsolationError(message); };
const lower = (p) => path.resolve(p).toLowerCase();
const sameOrInside = (dir, p) => {
  const rel = path.relative(lower(dir), lower(p));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};
const strictlyInside = (dir, p) => lower(dir) !== lower(p) && sameOrInside(dir, p);

/**
 * Where your NORMAL VS Code keeps things. No path the launcher uses may be at or inside one of these. Paths only:
 * nothing here is opened or read.
 */
export function normalVSCodeLocations({ home = REAL_HOME, env = process.env } = {}) {
  return [
    path.join(home, ".vscode"), // argv.json and your extensions
    env.APPDATA && path.join(env.APPDATA, "Code"), // your profile (settings, state, workspace storage)
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs", "Microsoft VS Code"), // the user install
    env.ProgramFiles && path.join(env.ProgramFiles, "Microsoft VS Code"), // a system install
    env["ProgramFiles(x86)"] && path.join(env["ProgramFiles(x86)"], "Microsoft VS Code"),
  ].filter(Boolean).map((p) => path.resolve(p));
}

/**
 * Checks the portable copy before EVERY launch. Throws IsolationError (nothing is started) if anything is off.
 * `expectedRoot` exists for the unit tests' fake copies; the suite never passes it, so only PORTABLE_ROOT is accepted.
 */
export function verifyPortableCopy(root = PORTABLE_ROOT, { expectedRoot = PORTABLE_ROOT, signature = readSignature, pinned = PINNED } = {}) {
  const resolved = path.resolve(root);
  if (lower(resolved) !== lower(expectedRoot)) refuse(`it must be the portable copy in ${expectedRoot}, not ${resolved}.`);
  for (const loc of normalVSCodeLocations()) {
    if (sameOrInside(loc, resolved)) refuse(`${resolved} is part of your normal VS Code (${loc}).`);
  }
  const exe = path.join(resolved, "Code.exe");
  const cli = path.join(resolved, "bin", "code.cmd");
  if (!fs.existsSync(exe)) refuse(`the portable VS Code isn't installed (${exe} is missing). Run: npm run setup:vscode-test -- --yes (in mentor/).`);
  for (const p of [resolved, path.dirname(resolved), path.dirname(path.dirname(resolved))]) {
    if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink()) refuse(`${p} is a link or junction, so the copy isn't where it looks.`);
  }
  for (const f of [exe, cli]) {
    if (!fs.existsSync(f)) refuse(`${f} is missing.`);
    if (lower(fs.realpathSync.native(f)) !== lower(f)) refuse(`${f} is reached through a link.`);
  }
  let marker;
  try { marker = JSON.parse(fs.readFileSync(path.join(resolved, MARKER_FILE), "utf8")); } catch { refuse(`${MARKER_FILE} is missing or unreadable: install the copy with npm run setup:vscode-test.`); }
  if (marker.version !== pinned.version || marker.commit !== pinned.commit) refuse(`the copy was installed for ${marker.version} / ${marker.commit}, not ${pinned.version} / ${pinned.commit}.`);
  try { checkProduct(JSON.parse(fs.readFileSync(findProductJson(resolved, pinned), "utf8")), pinned); } catch (err) { refuse(err.message); }
  if (!fs.existsSync(path.join(resolved, "data")) || !fs.statSync(path.join(resolved, "data")).isDirectory()) refuse("the copy's data folder is missing.");
  // The `code` command must start the Code.exe next to it (this copy), never a Code.exe found elsewhere.
  if (!/^"%~dp0\.\.\\Code\.exe" /im.test(fs.readFileSync(cli, "utf8"))) refuse(`${cli} doesn't start this copy's own Code.exe.`);
  try { evaluateSignature(signature(exe)); } catch (err) { refuse(err.message); }
  return { root: resolved, exe, cli };
}

/**
 * The child's environment: yours WITHOUT any VS Code or Electron variable (VSCODE_IPC_HOOK_CLI, for one, would make
 * `code` talk to your own window), and with this run's portable folder, home and the TEST app's bridge file.
 */
export function isolatedEnv({ dirs, bridgeFile, base = process.env }) {
  const env = {};
  for (const [key, value] of Object.entries(base)) {
    if (/^(VSCODE_|ELECTRON_)/i.test(key) || /^(USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|KIRITAN_BRIDGE_FILE)$/i.test(key)) continue;
    env[key] = value;
  }
  const drive = path.parse(dirs.home).root.replace(/\\$/, ""); // "C:"
  return {
    ...env,
    VSCODE_PORTABLE: dirs.portable,
    USERPROFILE: dirs.home,
    HOME: dirs.home,
    HOMEDRIVE: drive,
    HOMEPATH: dirs.home.slice(drive.length),
    KIRITAN_BRIDGE_FILE: bridgeFile,
  };
}

/** Everything about one launch, computed (not started): program, arguments, environment and folders. */
export function buildLaunchPlan({ copy, base, workspace, files = [], bridgeFile, env = process.env }) {
  const dirs = {
    base,
    portable: path.join(base, "portable"),
    user: path.join(base, "user"),
    extensions: path.join(base, "extensions"),
    home: path.join(base, "home"),
  };
  const common = ["--user-data-dir", dirs.user, "--extensions-dir", dirs.extensions];
  return {
    exe: copy.exe,
    cli: copy.cli,
    common,
    args: [...common, `--extensionDevelopmentPath=${EXTENSION_DIR}`, "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--new-window", workspace, ...files],
    env: isolatedEnv({ dirs, bridgeFile, base: env }),
    dirs,
    workspace,
  };
}

/** Checks a plan before the process is created. Throws IsolationError on the first problem. */
export function checkLaunchPlan(plan, { copy, tmpRoot = os.tmpdir(), realHome = REAL_HOME, realBridgeFile = path.join(REAL_HOME, ".code-hero", "bridge.json") } = {}) {
  if (lower(plan.exe) !== lower(copy.exe) || !strictlyInside(copy.root, plan.exe)) refuse(`the program must be the portable copy's Code.exe, not ${plan.exe}.`);
  if (lower(plan.cli) !== lower(copy.cli) || !strictlyInside(copy.root, plan.cli)) refuse(`the code command must be the portable copy's, not ${plan.cli}.`);
  const { dirs } = plan;
  if (!strictlyInside(tmpRoot, dirs.base)) refuse(`the run folder ${dirs.base} must be inside the temp folder ${tmpRoot}.`);
  const dataDirs = ["portable", "user", "extensions", "home"].map((k) => [k, dirs[k]]);
  if (new Set(dataDirs.map(([, d]) => lower(d))).size !== dataDirs.length) refuse("two data folders are the same.");
  const normal = normalVSCodeLocations({ home: realHome });
  for (const [name, dir] of dataDirs) {
    if (!strictlyInside(dirs.base, dir)) refuse(`the ${name} folder ${dir} isn't inside this run's folder.`);
    for (const loc of normal) if (sameOrInside(loc, dir)) refuse(`the ${name} folder is part of your normal VS Code (${loc}).`);
  }
  for (const loc of normal) if (sameOrInside(loc, plan.workspace)) refuse(`the workspace is inside your normal VS Code (${loc}).`);
  const argValue = (flag) => { const i = plan.args.indexOf(flag); return i >= 0 ? plan.args[i + 1] : undefined; };
  if (lower(argValue("--user-data-dir") ?? "") !== lower(dirs.user)) refuse("--user-data-dir isn't this run's user folder.");
  if (lower(argValue("--extensions-dir") ?? "") !== lower(dirs.extensions)) refuse("--extensions-dir isn't this run's extensions folder.");
  if (!plan.args.includes(`--extensionDevelopmentPath=${EXTENSION_DIR}`)) refuse("the Kiritan extension must be loaded from source.");
  const env = plan.env;
  if (lower(env.VSCODE_PORTABLE ?? "") !== lower(dirs.portable)) refuse("VSCODE_PORTABLE isn't this run's portable folder.");
  for (const key of ["USERPROFILE", "HOME"]) if (lower(env[key] ?? "") !== lower(dirs.home)) refuse(`${key} isn't this run's home folder.`);
  if (lower(`${env.HOMEDRIVE ?? ""}${env.HOMEPATH ?? ""}`) !== lower(dirs.home)) refuse("HOMEDRIVE + HOMEPATH isn't this run's home folder.");
  if (lower(env.USERPROFILE ?? "") === lower(realHome)) refuse("USERPROFILE is your real home.");
  const extra = Object.keys(env).filter((k) => /^(VSCODE_|ELECTRON_)/i.test(k) && k !== "VSCODE_PORTABLE");
  if (extra.length) refuse(`inherited VS Code/Electron variables are still set: ${extra.join(", ")}.`);
  const bridge = env.KIRITAN_BRIDGE_FILE;
  if (!bridge || !path.isAbsolute(bridge)) refuse("KIRITAN_BRIDGE_FILE must be the TEST app's bridge file (an absolute path).");
  if (lower(bridge) === lower(realBridgeFile)) refuse("KIRITAN_BRIDGE_FILE is your real bridge file.");
  if (!strictlyInside(tmpRoot, bridge)) refuse("KIRITAN_BRIDGE_FILE must be inside the temp folder (the test app's own).");
  return true;
}

function killTree(pid) {
  if (!pid) return;
  try { execFileSync(TASKKILL_EXE, ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch { /* already gone */ }
}
const pauseSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const removeDir = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Starts the portable instance on `workspace`, opening `files`. Resolves to { pid, profileDir, dirs, argvFile,
 * isExited(), open(file), close() } once isolation is confirmed; otherwise the instance is killed, its folder removed,
 * and this rejects. `deps` are for the unit tests (fake spawn, kill, signature, copy); the suite passes none.
 */
export async function startTestVSCode({ workspace, files = [], bridgeFile }, deps = {}) {
  const {
    spawn = nodeSpawn, kill = killTree, signature = readSignature, portableRoot = PORTABLE_ROOT, expectedRoot = PORTABLE_ROOT,
    argvTimeoutMs = ARGV_TIMEOUT_MS, pollMs = 100, rm = removeDir, pause = pauseSync, tmpRoot = os.tmpdir(),
  } = deps;
  if (!bridgeFile || !path.isAbsolute(bridgeFile)) throw new IsolationError("it needs the TEST app's bridge file.");
  const copy = verifyPortableCopy(portableRoot, { expectedRoot, signature });
  const base = fs.mkdtempSync(path.join(tmpRoot, "kiritan-e2e-vscode-"));
  let proc = null;
  let exited = false;

  const close = () => {
    if (!exited && proc?.pid) kill(proc.pid); // the whole process tree
    for (let attempt = 0; attempt < 25; attempt++) {
      try {
        rm(base);
        return;
      } catch {
        pause(200);
      }
    }
  };

  try {
    const plan = buildLaunchPlan({ copy, base, workspace, files, bridgeFile });
    checkLaunchPlan(plan, { copy, tmpRoot });
    // VS Code moves its TMP/TEMP into <portable>/tmp when that folder exists, so its temp files stay in this run too.
    for (const dir of [plan.dirs.portable, path.join(plan.dirs.portable, "tmp"), path.join(plan.dirs.user, "User"), plan.dirs.extensions, plan.dirs.home]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(path.join(plan.dirs.user, "User", "settings.json"), JSON.stringify(TEST_SETTINGS, null, 2));
    proc = spawn(plan.exe, plan.args, { env: plan.env, stdio: "ignore" });
    proc.on?.("exit", () => { exited = true; });

    // Fail closed: accepted only when argv.json appears in THIS run's portable folder.
    const argvFile = path.join(plan.dirs.portable, "argv.json");
    const until = Date.now() + argvTimeoutMs;
    while (!fs.existsSync(argvFile)) {
      if (exited) throw new IsolationError("isolation not confirmed: the test VS Code exited before creating argv.json in this run's portable folder.");
      if (Date.now() >= until) throw new IsolationError(`isolation not confirmed: no argv.json appeared in this run's portable folder within ${argvTimeoutMs / 1000} s. The instance was stopped.`);
      await wait(pollMs);
    }
    return {
      pid: proc.pid,
      profileDir: base,
      dirs: plan.dirs,
      argvFile,
      isExited: () => exited,
      // Opens a file in THIS instance only: the copy's own code command, the same isolated environment and folders.
      open: (file) => execFileSync(CMD_EXE, ["/d", "/c", plan.cli, ...plan.common, "-r", file], { env: plan.env, stdio: "ignore", windowsHide: true }),
      close,
    };
  } catch (err) {
    close();
    throw err;
  }
}
