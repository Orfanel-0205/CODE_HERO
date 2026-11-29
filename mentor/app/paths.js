// Where the window app (main.js) keeps the files it writes. Pure (no Electron), so a unit test can check it.
//
// M2 test-isolation fix (2026-11-29): before this, settings.json, the portrait cache and the VOICEVOX engine's pid
// file were always written to the REAL mentor/cache, even by window tests (the voice suite changed and restored the
// learner's speech speed in the real settings.json).
//   - MENTOR_CACHE_DIR moves all three (tests only).
//   - MENTOR_TEST_ROOT (tests only; a list of folders separated by ";") makes the app REFUSE TO START if any file it
//     writes would land outside those folders, including a missing override that would fall back to a real default.
//     Fail closed, checked before anything is read or written.
import os from "node:os";
import path from "node:path";

/** Exit code when a test profile is unsafe, so the test launcher can say why the window never opened. */
export const UNSAFE_TEST_PROFILE_EXIT = 78;

/**
 * Every write-capable path, resolved from the environment the same way main.js and core.js resolve them.
 * env.MENTOR_TEST_ROOT set → throws unless every one of them is inside a test root.
 */
export function appPaths({ mentorDir, env = process.env }) {
  const cacheDir = path.resolve(env.MENTOR_CACHE_DIR || path.join(mentorDir, "cache"));
  const paths = {
    cacheDir,                                                // the portrait image is cached here too
    settingsFile: path.join(cacheDir, "settings.json"),      // speech speed
    enginePidFile: path.join(cacheDir, "voicevox-engine.pid"),
    windowFile: path.resolve(env.MENTOR_WINDOW_FILE || path.join(cacheDir, "window.json")),
  };
  if (env.MENTOR_TEST_ROOT) assertTestProfile(env, paths);
  return paths;
}

const inside = (root, target) => {
  const rel = path.relative(path.resolve(root).toLowerCase(), path.resolve(target).toLowerCase());
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/**
 * The files Kiritan writes in a window test, and the folder each one comes from. A missing override counts as
 * outside: it would fall back to the learner's real folder (mentor/logs, %APPDATA%\CODE_HERO\audit-secure, ...).
 * Not covered (documented): Electron's own userData folder (it holds the one-Kiritan-at-a-time lock, kept on purpose
 * since M1 Step 0) and the VS Code bridge file (the real-VS-Code suite needs the real one).
 */
export function writablePathsForTest(env, paths) {
  return {
    "settings, portrait and engine pid (MENTOR_CACHE_DIR)": env.MENTOR_CACHE_DIR ? paths.cacheDir : null,
    "window size (MENTOR_WINDOW_FILE)": env.MENTOR_WINDOW_FILE ? paths.windowFile : null,
    "web storage (MENTOR_SESSION_DATA_DIR)": env.MENTOR_SESSION_DATA_DIR || null,
    "logs (MENTOR_LOG_DIR)": env.MENTOR_LOG_DIR || null,
    "audit key and anchors (MENTOR_SECURE_DIR)": env.MENTOR_SECURE_DIR || null,
    "sandbox runs (MENTOR_SANDBOX_DIR)": env.MENTOR_SANDBOX_DIR || null,
  };
}

export function assertTestProfile(env, paths) {
  const roots = String(env.MENTOR_TEST_ROOT).split(";").map((r) => r.trim()).filter(Boolean);
  if (!roots.length) throw new Error("Unsafe test profile: MENTOR_TEST_ROOT is empty.");
  const bad = Object.entries(writablePathsForTest(env, paths))
    .filter(([, value]) => !value || !roots.some((root) => inside(root, value)))
    .map(([label, value]) => `${label}: ${value ?? "not set (would use the real folder)"}`);
  if (bad.length) throw new Error(`Unsafe test profile, outside the test folder: ${bad.join("; ")}`);
}

/** For the test launcher: is this path inside the system temp folder? */
export function insideTempFolder(target, tmp = os.tmpdir()) {
  return inside(tmp, target);
}
