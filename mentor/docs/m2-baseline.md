# M2 Test Baseline

Numbers for M2 "Live Context v2" ([m2-plan.md](m2-plan.md)). Every number here was produced by running the tests, never written in advance. The M1 history is in [m1-baseline.md](m1-baseline.md).

## Commands

| Layer | Command (from `mentor/`) |
|---|---|
| Unit | `npm test` (fakes only; the network guard is loaded with `--import`) |
| Window suites (10) | each `tests/e2e/<name>.e2e.mjs`, one at a time (Kiritan closed): stop, teach, smoke, voice, cloud, code, build, audit, sandbox, layout |
| Real VS Code | `node tests/e2e/vscode.e2e.mjs` |
| Real database | `tests/db.test.js` with `MENTOR_TEST_DATABASE_URL` from `mentor/.env`, password hidden in the output |
| Audit chain | `npm run audit:verify` (read-only) |

## Step 0 (2026-11-29): plan, baseline, characterization tests (no app code changed)

| Layer | Result |
|---|---|
| Unit total | **369 tests: 368 pass, 0 fail, 1 skipped** (the real-PostgreSQL test, run separately below) = 353 (M1 final) + 16 in `m2-characterization.test.js` |
| Window: stop / teach / smoke / voice / cloud / code / build / audit / sandbox / layout | **14 / 19 / 11 / 26 (+1 timing line) / 17 / 28 / 22 / 13 / 10 / 15 ✔**, all exit 0 |
| **Window total** | **10 suites, 175 checks, all pass** (unchanged from M1) |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |
| Audit chain (the learner's real log) | **18 records**, every one signed and chained; the anchor matches record #18 (exit 0) |

Notes:
- **App code is exactly `m1`.** The code hash without the new test file is `b8e26a32…`, identical to the M1 final baseline. The full hash for this run (`e0810bfe…`) was the same before and after the window pass. The learner's window fingerprint (`0f8de15f…`) was unchanged after the run.
- **Characterization tests:** 16 (14 CHARACTERIZATION + 2 KEEP), 16/16 on their first run. To prove they notice the changes they pin, four planned M2 changes were simulated in `core.js` and each was restored right away (`git diff` on `core.js` is empty afterwards):

| Simulated change | Test that turned red |
|---|---|
| A: the editor counts only while VS Code is connected | P1 |
| B: only failed terminal runs are attached | P7 |
| C: no newest-by-modification-time fallback | P2, P9 |
| D: a 🌐 question treated as a normal one | KEEP (M1) |

- **The leftover folder** `lessons/phase-1-javascript/_e2e-vscode-mwzmll5b/` was kept and is untouched (the learner's decision). The VS Code e2e created and removed its own new fixture folder in this run.
- **Measured for Step 3 (P11):** a typed question with a 450-line file, an 8,000-character selection and terminal output builds a request of **53,636 characters ≈ 15,325 estimated tokens** (characters ÷ 3.5) for `num_ctx` **4,096** with `num_predict` 500, about 3.7 times too big. The system prompt is 926 characters (≈ 265 tokens). What Ollama does with such a request is still unmeasured (Step 3 measures it on gemma3:4b). Measured under `node --test`, with the fake Ollama.

### Changed checks
None yet. When an M2 step changes behavior a CHARACTERIZATION test pins, that test is updated in the same step and listed here (finding, old expectation, new expectation, reason).

### Unexpected findings in Step 0
1. **My measurement script wrote two files into the learner's real audit folder (fixed process, files kept pending the learner's decision).**
   - **What happened:** a first attempt at the P11 measurement imported the test helper `makeMentor` into a **plain** Node script. Outside `node --test`, the helpers behave like the real app.
   - **What it touched:** the script read the real `mentor/.env` (the network guard blocked the Groq connection before any DNS lookup or byte was sent), and used the real `%APPDATA%\CODE_HERO\audit-secure` folder. Two runs each created a new anchor for their temporary log folder: `anchor-5ef29bcbfbf82f6e.json` (`…\Temp\kiritan-test-gsvqVH\logs\audit`) and `anchor-de1485ee9a2b69dd.json` (`…\Temp\kiritan-test-PwLth3\logs\audit`), both folders already deleted.
   - **What was not touched:** `audit.key` (2026-11-28 07:49) and the real log's anchor `anchor-7a3b478a298832d2.json` (2026-11-28 14:43). `audit:verify` passes (18 records) and wrote nothing. The real sandbox folder is empty. `mentor/logs/` is untouched since 2026-11-28.
   - **The two orphan anchors are inert:** each names a folder that no longer exists. Deleting them only with the learner's approval.
   - **The measurement was redone under `node --test`;** the audit folder and `settings.json` were checked before and after (unchanged).
2. **The voice window suite writes the learner's real `mentor/cache/settings.json`** (old behavior since Phase 4): it changes the speech speed and then restores the speed it read at the start ([voice.e2e.mjs:162](../tests/e2e/voice.e2e.mjs#L162)). The content after this run is unchanged (`{"speechSpeed":1}`), but the file is written, and an interrupted run would leave the speed changed. Unlike `window.json` and localStorage (isolated in M1 Step 0), it has no test-only path, and the fingerprint check doesn't cover it. Proposed (not done): a `MENTOR_SETTINGS_FILE` for window tests and `settings.json` in the fingerprint, as a small separate fix with the learner's approval.
3. **Correction to the Phase 0 audit:** the leftover `hello.js` does not contain the `print` bug. It is the test fixture plus one fix accepted in the real app on 2026-11-28 07:53 (see m2-plan.md).

## Test-isolation fix (2026-11-29, before Step 1; a separate change, approved as such by the learner)

**Fixes Step 0 finding 2.** Window tests no longer touch the real `mentor/cache` (settings.json, portrait cache, VOICEVOX engine pid file).

- **What changed:**
  - `app/paths.js` (new, pure) resolves every file the window app writes. `MENTOR_CACHE_DIR` moves the cache.
  - `MENTOR_TEST_ROOT` makes the app refuse to start (exit 78), before anything is read or written, if any write path, or a missing override, would land outside the test folders.
  - `main.js` takes its paths from it, before the single-instance lock.
  - `tests/e2e/cdp.mjs` `testProfileEnv` builds the profile for every window launch. A test's own paths must be inside the system temp folder.
  - The launcher reports exit code 78 as "refused to start", and deletes its temp folder when a test stops early (failure, error, normal end, Ctrl+C). A hard kill runs no handler; then only the temp folder is left.
  - The voice suite checks that the new speed lands in the TEST profile's settings.json, and that the real file keeps the same bytes and time, during the run and again after the app quits.
- **Not covered on purpose:** Electron's own `userData` folder (the one-Kiritan-at-a-time lock, kept since M1 Step 0) and `~/.code-hero/bridge.json` (the real-VS-Code suite needs the real one).

| Layer | Result |
|---|---|
| Unit total | **375 tests: 374 pass, 0 fail, 1 skipped** = 369 + 6 in `app-paths.test.js` |
| Window: stop / teach / smoke / voice / cloud / code / build / audit / sandbox / layout | **14 / 19 / 11 / 29 (+1 timing line) / 17 / 28 / 22 / 13 / 10 / 15 ✔**, all exit 0 (voice 26 → 29: the two settings checks and the after-quit check) |
| **Window total** | **10 suites, 178 checks, all pass** in one pass |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |
| Audit chain (the learner's real log) | **18 records**, every one signed and chained; the anchor matches record #18 |

Notes:
- **Real data unchanged, measured.** A read-only snapshot (names, sizes, modification times, content hashes) of `mentor/cache`, `mentor/logs`, `%APPDATA%\CODE_HERO\audit-secure`, the sandbox root, `~/.code-hero` and Electron's `userData` (top level) was identical before the first window run and after the last one (three full window passes, a rerun of three suites, and the refusal check). The code hash (`8b598b14…`) was the same before and after the final pass; the window fingerprint was unchanged.
- **Red checks** (each restored; no `MUTATION` lines left):
  - No cache redirect in the launcher → 3 unit tests red, **and the real window app refused to start in 984 ms (exit 78)**, with the real `mentor/cache` unchanged (names, sizes, times, contents).
  - Guard removed from `app/paths.js` → the 2 REGRESSION tests red.
  - A hard-coded settings path in `main.js` → the source test red.
- **One failed pass, not reproduced:**
  - The first full window pass after the change had 3 failures: stop ("voice playing"), smoke ("review summary spoken") and voice ("all sentences"). All were spoken-audio timeouts, with those suites running 2–4 times longer than usual. Every non-voice check passed, including the three settings checks.
  - **A hypothesis was measured and rejected:** the empty temp cache makes the app download the portrait from VOICEVOX. Measured on a freshly started engine, that takes 16 ms, and a warm sentence takes about 200 ms, even both at once.
  - An immediate rerun of the three suites passed (14 / 29 / 11), and so did the final full pass.
  - **Cause unknown;** the code was the same throughout (same hash). If it recurs, measure VOICEVOX synthesis time during the run before changing anything.

### Review of the two uncovered locations (2026-11-29, after `a4fd7a2`)
**Method:** a read-only file watcher (`fs.watch`, recursive) on the real locations during one full window pass (16 launches). It sees temporary writes that a before/after snapshot misses. The bridge.json events were the positive control. Reads are not visible to a watcher.

| | Electron's own folder | The VS Code bridge file |
|---|---|---|
| Exact path | `%APPDATA%\code-hero-mentor\lockfile` (the folder comes from the package name; window tests moved `sessionData` out of it in M1 Step 0) | `%USERPROFILE%\.code-hero\bridge.json` (the folder is created if missing) |
| Written during the pass | **only `lockfile`**: created at start, deleted at exit, 16 times (once per launch). Nothing else in the folder, not even `Local State` | created, written, deleted **4 times**: stop, smoke, build (first launch), vscode |
| Written / read by | Electron itself (`app.requestSingleInstanceLock()` in `main.js`), in every launch, test or real | Written by `bridge.js` `startBridge()` (from `main.js`, unless `MENTOR_NO_BRIDGE`). Read by `build.e2e` (port and token), `vscode.e2e` (checks it's removed), **and the learner's real VS Code extension** (on every heartbeat, every 20 s) |
| Access | write-capable (a temporary file) | write-capable (a temporary file with a fresh token) |
| Measured side effect | none beyond the lock file | **the real VS Code extension connected to a bridge-on TEST app after 2.1 s and sent it the open `.js` file with its content** (local only, kept in the test's temp profile). A test's result can depend on what the learner has open, and the real VS Code receives the test app's events |
| Can it be redirected? | Technically yes (`app.setPath("userData")`), but then the lock would no longer stop a real Kiritan started during a test run (the launcher only checks before launching) | stop and smoke don't use the bridge: `MENTOR_NO_BRIDGE` would remove it. build: a test-only bridge file (`bridge.js` already takes a `file` option) that the test reads. **vscode: no**, because the real extension reads the fixed real path inside VS Code's own process |
| Narrower isolation (proposed, not done) | keep it: the lock file IS the protection. Optionally, refuse to start a window test while `lockfile` exists | the three changes above. The vscode suite stays the one intentional exception (it should refuse to run if a bridge.json already exists, and it already checks the file is removed) |

**Third-party folders touched by components the tests start:** at every start, the VOICEVOX engine creates and deletes `user.dict_csv-<uuid>.tmp` and `user.dict_compiled-<uuid>.tmp` in `%LOCALAPPDATA%\voicevox-engine\voicevox-engine\`. Ollama's folder had no events during a smoke run.

### Cleanup fix (found while investigating; uncommitted, on top of `a4fd7a2`)
- **Problem:** a window test that crashed right after launch left its temp folder behind, 3 of 3 times.
- **Measured cause** (with an instrumented copy of the launcher):
  - the early-stop cleanup did run;
  - killing only the main process left Electron's helpers alive;
  - even after a process-tree kill, a helper held the folder for a few milliseconds, so the delete failed with EPERM after 20 ms;
  - `rmSync`'s own `maxRetries` didn't retry that case.
- **Fix:** `taskkill /PID … /T /F`, then an explicit retry loop with a synchronous 200 ms pause (at most 5 s; it may run inside process `exit`).
- **Result:** 3 of 3 crash runs left no folder and no process. The full pass (178/178, VS Code 8/8) and the unit suite (374/375 + 1 skipped) ran with it. Not tested: a real console Ctrl+C (it calls the same function).

### Voice timeout investigation (stage-level timing, 2026-11-29)
Stage timing came from a harness that observes the window (status messages, portrait, answer finished, every speech chunk, every audio element's `playing` / `ended`) and, from outside, the engine's `/version`, NVIDIA GPU memory and load, and the engine's RAM. No timeouts were changed.

| Stage | Normal mode, 3 runs | CPU-only engine (diagnostic) | Failed run (12:02–12:09; no stage timing exists) |
|---|---|---|---|
| Engine answering, after launch | 8.4 / 3.7 / 4.1 s | started beforehand | not recorded |
| Portrait / cache | arrives together with "voice is ready" (the download itself: 16 ms) | instant | not recorded |
| First chunk after "voice ready" | 4.2 / 3.6 / 3.3 s | 4.6 s after the answer | stop: no audio within 40 s after the answer |
| Later chunks | every 0.18–0.51 s | every 1.3–2.0 s | voice: speech still playing after 60 s (screenshot at 12:08:10) |
| Answer → all audio played (about 15 s of audio) | 28.2 / 22.5 / 22.1 s | 21.4 s | voice suite took 175 s instead of 32–46 s |
| Quit / engine gone | 0.6–1.1 s | 0.6 s | quit cleanly |

- **Margins:** under normal conditions, the tests' limits (40 s, 60 s) leave at least 3× headroom. Even a CPU-only engine stays inside them.
- **Rejected by measurement:**
  - the portrait download from an empty test cache (16 ms);
  - CPU-only synthesis (fast enough, and its RAM fingerprint, 273 / 373 MB, doesn't match the failed run's 443 / 576 MB);
  - the AI model still occupying GPU memory (Ollama keeps it 5 minutes; the failed run started about 15 minutes after the last use);
  - GPU driver resets or errors (none in the System or Application event logs between 11:55 and 12:15);
  - a code difference (the same hash in the failing and passing runs).
- **The one correlation found:** the failed run is the only run that happened entirely below about 20% battery. The battery report shows it on battery, about 17% → 13%; the charger was connected at 12:11:35 with 11% left. Windows' default Energy Saver threshold is 20%, but this laptop's setting couldn't be read. Every passing run was on battery at about 26–87%.
- **Unverified mechanism:** VOICEVOX picks "GPU 0" for DirectML and lists the NVIDIA card, the Intel UHD (128 MiB) and a software renderer. The app discards the engine's output, so the device used in the failed run is unknown. The failed run's GPU averages are diluted (the suite ran twice as long), so they don't prove anything about the device.
- **Classification:** **unresolved intermittent failure, correlated with a low-battery period.** The tests' timing assumptions hold with wide margins under normal conditions, and there is no evidence of an application error (no errors were logged, and speech was still progressing). Not labeled a flaky test.
- **To diagnose a recurrence:** note the power source and charge level, keep the engine's device lines, and run the stage harness.

## Follow-up after review (2026-11-29): bridge isolation, voice diagnostics, cleanup regression test
**Approved by the learner:**
- bridge off for stop and smoke;
- a test-only bridge file for build;
- a dedicated VS Code instance for the real-VS-Code suite;
- voice diagnostics;
- a regression test for the crash cleanup;
- one separate commit on top of `a4fd7a2`, which stays untouched.

- **Bridge:**
  - Every window launch gets its own bridge file (`MENTOR_BRIDGE_FILE`, set by `testProfileEnv`). `app/paths.js` makes a test profile refuse to start if its bridge would use the real file. `main.js` passes the file to `startBridge`.
  - `bridge.js` counts every request at its first line, rejected ones too. `GET /stats` exists only in a test profile, needs the token, and keeps context metadata only (path, workspace folders, size).
- **stop and smoke** run with the bridge off. `checkNoEditorContext` checks:
  - netstat shows no listening port except the DevTools port;
  - no bridge file was created;
  - no editor events, file, selection or problems arrived;
  - no editor-only phrase appears in any AI request. smoke reaches the real Ollama through `tests/helpers/recording-proxy.js`, which keeps bodies in memory only.
- **build** reads its own bridge file and checks that the bridge received exactly its 2 `/context` messages, all answered 200, and nothing else.
- **vscode** runs a dedicated instance (`tests/e2e/vscode-instance.mjs`):
  - its own `--user-data-dir` and `--extensions-dir`;
  - the extension from source (`--extensionDevelopmentPath`), found through `KIRITAN_BRIDGE_FILE` (`kiritan-vscode/lib.js` `bridgeFilePath`);
  - no `VSCODE_*` or `ELECTRON_*` variables;
  - workspace trust and Git off;
  - a fixture folder with a random marker and a copy of the lessons' `jsconfig.json`.

  It checks that the marker arrived, that every context came from the test workspace, that every `/context` was accepted, that nothing was rejected, and that the real bridge file never appeared. Afterwards, the instance's processes and profile are gone.
- **Voice diagnostics** (stop, smoke, voice; printed on every run):
  - battery level and charging state (the window's Battery API), and the power source (Electron `powerMonitor`);
  - the engine's device from its own log, kept to device lines only (`voicevox.engineDiagnostics`; "unavailable" when the app didn't start the engine);
  - engine readiness and stage timings.

  Example from a passing run: battery 57% (not charging), on battery; DirectML (device_id=0) on "NVIDIA GeForce RTX 4050 Laptop GPU"; engine ready after 4.1 s. No timeout was changed and no GPU was chosen.
- **Cleanup:** `tests/e2e/cleanup.e2e.mjs` (window suite #11) crashes a test right after launch, twice, and checks that its temp folder and processes are gone.

| Layer | Result |
|---|---|
| Unit total | **381 tests: 380 pass, 0 fail, 1 skipped** = 375 + 6 (bridge 1, app paths 2, voice engine 2, extension lib 1) |
| Window: stop / teach / smoke / voice / cloud / code / build / audit / sandbox / layout / cleanup | **18 / 19 / 15 / 29 (+1 timing line) / 17 / 28 / 25 / 13 / 10 / 15 / 6 ✔**, all exit 0 |
| **Window total** | **11 suites, 195 checks, all pass** in one pass |
| Real VS Code (dedicated instance) | **15 ✔**, exit 0 |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |
| Audit chain (the learner's real log) | **18 records**, every one signed and chained; the anchor matches record #18 |

Notes:
- **Real data, watched live during the full pass:**
  - The only events were Electron's `lockfile`: 36, which is 18 launches.
  - **Zero events** for `~/.code-hero/bridge.json` (before: 4 writes per pass), `mentor/cache`, `mentor/logs`, `%APPDATA%\CODE_HERO` and `%LOCALAPPDATA%\CODE_HERO`.
  - The snapshots of those locations are unchanged since before the first isolation run.
  - The learner's `~/.vscode/argv.json` and installed extensions are unchanged.
  - No Electron, voice-engine or test VS Code process and no test temp folder was left.
  - The code hashes (app, tests, extension) were the same before and after, and the window fingerprint is unchanged.
- **Red checks** (each restored, verified by hash):
  - Counting only accepted requests, dropping the bridge file from the guard, and ignoring `KIRITAN_BRIDGE_FILE`: 5 unit tests red.
  - E1, stop with the bridge on: the port check went red ("also: 127.0.0.1:53515").
  - E2, a foreign context sent to the vscode suite's test bridge: the workspace check went red ("1 from anywhere else").
- **Changed checks:**
  - stop +4 and smoke +4 (bridge off);
  - build +3 (its own bridge file, exact counts, its own contexts);
  - vscode rewritten, 8 → 15 checks; the old switch from the real lesson file is now a switch between two fixture files;
  - cleanup is new.
- **Found while implementing:**
  - (a) Measured: without a copy of the lessons' `jsconfig.json` inside the fixture folder, VS Code's checker reported no `print` problem in the dedicated instance (the first run failed only that step; the copy fixed it).
  - (b) During one focused run the watcher saw two **access-time** events (Windows tracks access times here: `DisableLastAccess = 2`) with no write: `mentor/cache/sandbox-firewall.json`, read by the sandbox's firewall check by design, and one directory read of `mentor/logs/audit` when a vscode run ended, by an **unidentified** process. Git was then turned off in the test instance. No such event happened during the full pass.
  - (c) The stage "audio playing" is the browser's real start of sound. The stop suite stops speech right after `play()`, so its first answer has none.
- **Not verified:** a real console Ctrl+C (the cleanup suite prints this as a note, not a check).
