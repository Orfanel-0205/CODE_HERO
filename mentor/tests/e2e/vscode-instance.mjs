// A DEDICATED VS Code instance for the real-VS-Code suite (2026-11-29, bridge isolation): its own throwaway profile
// (--user-data-dir), its own empty extensions folder, the Kiritan extension loaded from source
// (--extensionDevelopmentPath, nothing is installed anywhere), and one test workspace. It finds the TEST app through
// KIRITAN_BRIDGE_FILE, so the learner's normal VS Code is never asked to open anything and never finds the test app.
// (Before this, the suite ran `code -r <file>` in the learner's own VS Code window.)

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { MENTOR } from "./cdp.mjs";

const CODE_DIR = path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code");
export const CODE_EXE = path.join(CODE_DIR, "Code.exe");
const CODE_CLI = path.join(CODE_DIR, "bin", "code.cmd");
const EXTENSION_DIR = path.resolve(MENTOR, "..", "kiritan-vscode");

// Settings for the throwaway profile: no trust prompt (it would turn the extension off in Restricted Mode), no
// welcome page, no updates, no telemetry, nothing restored from a previous session.
const TEST_SETTINGS = {
  "security.workspace.trust.enabled": false,
  "workbench.startupEditor": "none",
  "window.restoreWindows": "none",
  "update.mode": "none",
  "extensions.autoUpdate": false,
  "extensions.autoCheckUpdates": false,
  "telemetry.telemetryLevel": "off",
  "workbench.enableExperiments": false,
  "workbench.tips.enabled": false,
  // The test workspace sits inside the learner's CODE_HERO repository: the test instance must not run Git on it.
  "git.enabled": false,
  "git.autoRepositoryDetection": false,
  "git.openRepositoryInParentFolders": "never",
};

/**
 * The environment for the test instance: the learner's environment WITHOUT any VS Code or Electron variables. Inside
 * VS Code's terminal, VSCODE_IPC_HOOK_CLI makes the `code` command talk to the learner's own window, so it must go.
 */
export function testVSCodeEnv(extra = {}, base = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(base)) if (!/^(VSCODE_|ELECTRON_)/i.test(key)) env[key] = value;
  return { ...env, ...extra };
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Starts the instance on `workspace`, opening `files`. Returns { pid, open(file), close() }. */
export function startTestVSCode({ workspace, files = [], bridgeFile }) {
  if (!fs.existsSync(CODE_EXE)) throw new Error(`VS Code wasn't found at ${CODE_EXE}.`);
  if (!bridgeFile || !path.isAbsolute(bridgeFile)) throw new Error("The test VS Code needs the TEST app's bridge file.");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-e2e-vscode-"));
  const userDataDir = path.join(base, "user");
  const extensionsDir = path.join(base, "extensions");
  fs.mkdirSync(path.join(userDataDir, "User"), { recursive: true });
  fs.mkdirSync(extensionsDir, { recursive: true });
  fs.writeFileSync(path.join(userDataDir, "User", "settings.json"), JSON.stringify(TEST_SETTINGS, null, 2));
  const env = testVSCodeEnv({ KIRITAN_BRIDGE_FILE: bridgeFile });
  const common = ["--user-data-dir", userDataDir, "--extensions-dir", extensionsDir];
  const proc = spawn(CODE_EXE, [...common, `--extensionDevelopmentPath=${EXTENSION_DIR}`, "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--new-window", workspace, ...files], { env, stdio: "ignore" });
  let exited = false;
  proc.on("exit", () => { exited = true; });

  const close = () => {
    if (!exited && proc.pid) {
      try { execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch { /* already gone */ }
    }
    for (let attempt = 0; attempt < 25; attempt++) {
      try {
        fs.rmSync(base, { recursive: true, force: true });
        return;
      } catch {
        pause(200);
      }
    }
  };
  return {
    pid: proc.pid,
    profileDir: base,
    isExited: () => exited,
    // Opens a file in THIS instance only (same --user-data-dir, and no VSCODE_IPC_HOOK_CLI in the environment).
    open: (file) => execFileSync("cmd", ["/c", CODE_CLI, ...common, "-r", file], { env: testVSCodeEnv(), stdio: "ignore", windowsHide: true }),
    close,
  };
}
