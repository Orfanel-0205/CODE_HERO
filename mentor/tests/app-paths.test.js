// M2 test-isolation fix (2026-11-29): window tests must never touch the learner's real files.
// Before the fix, the voice window suite wrote (and then restored) the real mentor/cache/settings.json, because
// main.js always used the real cache folder. These tests fail if that can happen again:
//   - the window-test profile puts every file the app writes inside the test's temp folder;
//   - a missing redirect makes the app REFUSE TO START (instead of falling back to the real folder);
//   - main.js takes every write path from app/paths.js, before anything is read or written.
// Pure checks: nothing here reads or writes the real settings, logs or audit folder.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { appPaths, writablePathsForTest, UNSAFE_TEST_PROFILE_EXIT } from "../app/paths.js";
import { testProfileEnv, WRITE_PATH_KEYS, REAL_BRIDGE_FILE } from "./e2e/cdp.mjs";
import { BRIDGE_FILE } from "../bridge.js";
import { MENTOR_DIR } from "../core.js";

const REAL_SETTINGS = path.join(MENTOR_DIR, "cache", "settings.json");
const insideDir = (dir, p) => {
  const rel = path.relative(dir.toLowerCase(), path.resolve(p).toLowerCase());
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-paths-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("without test variables, the app uses the real cache (what the learner's Kiritan uses)", () => {
  const paths = appPaths({ mentorDir: MENTOR_DIR, env: {} });
  assert.equal(paths.settingsFile, REAL_SETTINGS);
  assert.equal(paths.windowFile, path.join(MENTOR_DIR, "cache", "window.json"));
  assert.equal(paths.enginePidFile, path.join(MENTOR_DIR, "cache", "voicevox-engine.pid"));
});

test("the window-test profile puts EVERY file the app writes inside the test's temp folder, never the real settings", (t) => {
  const logDir = tempDir(t);
  const env = testProfileEnv(logDir);
  const paths = appPaths({ mentorDir: MENTOR_DIR, env }); // must not throw
  const writable = writablePathsForTest(env, paths);
  assert.equal(Object.keys(writable).length, WRITE_PATH_KEYS.length, "every write-path variable is checked");
  for (const [label, value] of Object.entries(writable)) assert.ok(value && insideDir(logDir, value), `${label} is outside the test folder: ${value}`);
  assert.ok(insideDir(logDir, paths.settingsFile));
  assert.notEqual(path.resolve(paths.settingsFile).toLowerCase(), REAL_SETTINGS.toLowerCase());
  assert.equal(env.MENTOR_ENV_FILE, "", "(no Groq key in window tests unless a test asks)");
});

test("REGRESSION: a window-test profile that forgets any redirect makes the app refuse to start, instead of using the real folder", (t) => {
  const env = testProfileEnv(tempDir(t));
  for (const key of WRITE_PATH_KEYS) {
    const broken = { ...env };
    delete broken[key];
    assert.throws(() => appPaths({ mentorDir: MENTOR_DIR, env: broken }), new RegExp(`\\(${key}\\): .*not set \\(would use the real folder\\)`), `${key} missing`);
  }
  // The exact bug this fixes: no cache redirect → settings.json would be the real one.
  const { MENTOR_CACHE_DIR, ...noCache } = env;
  assert.ok(MENTOR_CACHE_DIR);
  assert.throws(() => appPaths({ mentorDir: MENTOR_DIR, env: noCache }), /Unsafe test profile/);
  assert.equal(UNSAFE_TEST_PROFILE_EXIT, 78, "(the launcher reports this exit code as 'refused to start')");
});

test("REGRESSION: a write path pointing at a real folder (outside the test roots) is refused", (t) => {
  const env = testProfileEnv(tempDir(t));
  for (const [key, real] of [["MENTOR_CACHE_DIR", path.join(MENTOR_DIR, "cache")], ["MENTOR_LOG_DIR", path.join(MENTOR_DIR, "logs")], ["MENTOR_SECURE_DIR", path.join(process.env.APPDATA ?? os.homedir(), "CODE_HERO", "audit-secure")]]) {
    assert.throws(() => appPaths({ mentorDir: MENTOR_DIR, env: { ...env, [key]: real } }), /outside the test folder/, key);
  }
  assert.throws(() => appPaths({ mentorDir: MENTOR_DIR, env: { ...env, MENTOR_TEST_ROOT: " ; " } }), /MENTOR_TEST_ROOT is empty/);
});

test("the launcher refuses a test's own path outside the system temp folder, and allows (and checks) one inside it", (t) => {
  const logDir = tempDir(t);
  assert.throws(() => testProfileEnv(logDir, { MENTOR_LOG_DIR: path.join(MENTOR_DIR, "logs") }), /must be inside the system temp folder/);
  assert.throws(() => testProfileEnv(logDir, { MENTOR_CACHE_DIR: "" }), /must be inside the system temp folder/);
  const own = path.join(tempDir(t), "window-380.json"); // like the layout suite's own window file
  const env = testProfileEnv(logDir, { MENTOR_WINDOW_FILE: own });
  assert.equal(env.MENTOR_WINDOW_FILE, own);
  assert.ok(env.MENTOR_TEST_ROOT.split(";").includes(own), "its own path becomes an allowed root");
  assert.doesNotThrow(() => appPaths({ mentorDir: MENTOR_DIR, env }));
});

test("bridge isolation: a window-test profile gives the app its OWN bridge file; the real one is refused; with the bridge off, no file is needed", (t) => {
  const logDir = tempDir(t);
  const env = testProfileEnv(logDir);
  assert.equal(REAL_BRIDGE_FILE, BRIDGE_FILE, "(the tests and the app agree on where the real file is)");
  const paths = appPaths({ mentorDir: MENTOR_DIR, env });
  assert.ok(insideDir(logDir, paths.bridgeFile), "the test's own bridge file, inside its temp folder");
  assert.notEqual(paths.bridgeFile.toLowerCase(), REAL_BRIDGE_FILE.toLowerCase());
  const { MENTOR_BRIDGE_FILE, ...noBridgeFile } = env;
  assert.ok(MENTOR_BRIDGE_FILE);
  assert.throws(() => appPaths({ mentorDir: MENTOR_DIR, env: noBridgeFile }), /VS Code bridge file \(MENTOR_BRIDGE_FILE\): not set/, "bridge on without a test file: refuses to start");
  assert.throws(() => appPaths({ mentorDir: MENTOR_DIR, env: { ...env, MENTOR_BRIDGE_FILE: REAL_BRIDGE_FILE } }), /outside the test folder/, "the real file: refuses to start");
  assert.equal(appPaths({ mentorDir: MENTOR_DIR, env: { ...noBridgeFile, MENTOR_NO_BRIDGE: "1" } }).bridgeFile, null, "bridge off: no bridge file at all");
  assert.equal(appPaths({ mentorDir: MENTOR_DIR, env: {} }).bridgeFile, REAL_BRIDGE_FILE, "(the learner's real Kiritan: the normal file)");
});

test("main.js starts the bridge only with the bridge file from app/paths.js, and turns /stats on only for a test profile", () => {
  const source = fs.readFileSync(path.join(MENTOR_DIR, "app", "main.js"), "utf8");
  assert.match(source, /if \(config\.vscode\.enabled && PATHS\.bridgeFile\)/);
  assert.match(source, /startBridge\(mentor, \{ file: PATHS\.bridgeFile, statsEndpoint: Boolean\(process\.env\.MENTOR_TEST_ROOT\) \}\)/);
  assert.doesNotMatch(source, /startBridge\(mentor\)/, "never the default (real) file without going through app/paths.js");
});

test("main.js takes every write path from app/paths.js, before the single-instance lock and before reading settings", () => {
  const source = fs.readFileSync(path.join(MENTOR_DIR, "app", "main.js"), "utf8");
  const resolved = source.indexOf("PATHS = appPaths(");
  assert.ok(resolved > 0, "main.js resolves its paths with appPaths()");
  assert.ok(resolved < source.indexOf("requestSingleInstanceLock()"), "before the lock (which writes Electron's own folder)");
  assert.ok(resolved < source.indexOf("const settings = loadSettings()"), "before settings.json is read");
  for (const [name, from] of [["CACHE_DIR", "PATHS.cacheDir"], ["WINDOW_FILE", "PATHS.windowFile"], ["ENGINE_PID_FILE", "PATHS.enginePidFile"], ["SETTINGS_FILE", "PATHS.settingsFile"]]) {
    assert.match(source, new RegExp(`const ${name} = ${from.replace(".", "\\.")};`), `${name} comes from ${from}`);
  }
  assert.doesNotMatch(source, /path\.join\(MENTOR_DIR, "cache"\)|"settings\.json"|"window\.json"/, "no hard-coded cache path is left in main.js");
});
