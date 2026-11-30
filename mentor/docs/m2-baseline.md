# M2 Test Baseline

Numbers for M2 "Live Context v2" ([m2-plan.md](m2-plan.md)). Every number here was produced by running the tests, never written in advance. The M1 history is in [m1-baseline.md](m1-baseline.md).

## Commands

| Layer | Command (from `mentor/`) |
|---|---|
| Unit | `npm test` (fakes only; the network guard is loaded with `--import`) |
| Window suites (11) | each `tests/e2e/<name>.e2e.mjs`, one at a time (Kiritan closed): stop, teach, smoke, voice, cloud, code, build, audit, sandbox, layout, cleanup |
| Real VS Code | `node tests/e2e/vscode.e2e.mjs` (**on hold since 2026-11-30:** its dedicated instance writes the learner's real `~/.vscode/argv.json`; see Step 1) |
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
  - The learner's `~/.vscode/argv.json` and installed extensions are unchanged. **Corrected on 2026-11-30:** that was true for this pass only because an earlier test run had already written `argv.json`. The dedicated instance does write it (see Step 1, "Found during Step 1").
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

## Step 1 (2026-11-30): `workcontext.js` in core (not committed)

| Layer | Result |
|---|---|
| Unit total | **442 tests: 441 pass, 0 fail, 1 skipped** = 381 + 48 (`workcontext.test.js`) + 13 (`workcontext-bridge.test.js`). `m2-characterization.test.js` still has 16 tests |
| Window, first pass | stop **10 ✔ 1 ✖** (D1: its Full review relied on the newest-file fallback, below); teach 19; smoke 15; voice 29 (+1 timing line); cloud 17; code 28; build 25; audit 13; sandbox 10; layout 15; cleanup 6 |
| **Window, re-run** (stop fixed) | **stop 19 / teach 19 / smoke 15 / voice 29 (+1 timing line) / cloud 17 / code 28 / build 25 / audit 13 / sandbox 10 / layout 15 / cleanup 6 ✔, all exit 0: 11 suites, 196 checks** (= 195 + the new stop check) |
| Real VS Code (dedicated instance) | **15 ✔**, exit 0 (first pass). **Not re-run:** it writes the learner's real `argv.json` (finding a, below) |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |
| Audit chain (the learner's real log) | **18 records**, signed and chained; the anchor matches #18 (after both passes) |

Notes:
- **The code was fixed for each pass (hashes):**
  - First pass: of 146 files (app, tests, extension, docs), only `README.md` and `docs/m2-plan.md` changed (the app doesn't load them), plus `tests/e2e/stop.e2e.mjs`, edited after that suite had run.
  - Re-run: 128 of 128 code files unchanged.
- **Real data, watched live during both passes:**
  - Only Electron's `lockfile` changed (36 and 34 events).
  - Zero events in `~/.code-hero`, `mentor/cache`, `mentor/logs`, `%APPDATA%\CODE_HERO` and `%LOCALAPPDATA%\CODE_HERO`; their snapshots are unchanged.
  - The window's web storage and the installed VS Code extensions are unchanged.
  - The `_e2e-stop` fixture was removed; `_e2e-vscode-mwzmll5b` is kept.
  - Battery 71–72%, on AC power.
- **Red checks** (6 deliberate breaks; each restored, and the three files were verified by hash afterwards):

| Break | Tests that turned red (unit + bridge) |
|---|---|
| No seq comparison | R1 (both), plus R2, R5, R6, R8, eviction replay, selection lineage, bridge D2: 12 |
| One seq counter across sessions | R5 (both), plus R6, R7, R9, the focus-order tests and the other-window terminal test: 13 |
| Losing focus clears the active window | R7 (both): 2 |
| Legacy allowed whenever no protocol-2 window is connected | L2, bridge L1–L3: 2 |
| No server-side secret-file check | the unit, bridge and characterization (P5) secret tests: 3 |
| Header heartbeat before validation on the state routes | bridge R10 and "a refused message creates no window": 2 |

### Changed checks (Step 1)
- `m2-characterization.test.js`:
  - **Rewritten as "M2 Step 1 (Pn …)", each with a control:** P1 (a silent window's editor isn't used), P2 (no 30-minute rule), P4 (half-protocol → 400; legacy still arrival order), P5 (`.env` and relative paths → 400, nothing changes), P6 (no disk read outside CODE_HERO), P7 (only a failed run from the active workspace), P8 (Debug: no run older than 10 minutes; the pairing with the error's file stays CHARACTERIZATION for Step 3), P9 (no newest file).
  - **Still CHARACTERIZATION, reworded:** P10 (uses `lastSavedFile()` instead of `newestFile()`, plus a workspace so the run is eligible), P11 (sends `workspaceFolders`, so the run is still attached), P14 (legacy `exists: null`), P15 (legacy only).
- `core.test.js` ×3, `teaching.test.js` ×1, `policy.test.js` (setup only; assertions unchanged): they relied on the newest-file fallback, so they now simulate a save this session (`mentor.state.lastFile = file`).
- `tests/e2e/stop.e2e.mjs`: saves `lessons/_e2e-stop/hello.js` (with a per-run marker) before Full review, and gets one new check: "Full review reviewed the file saved this session (D1)". 18 → 19.

### Found during Step 1
- **(a) The dedicated test VS Code writes the learner's REAL `~/.vscode/argv.json`.** This is a pre-existing gap from the bridge-isolation follow-up, not from Step 1, and it is not fixed yet (waiting for the learner's decision).
  - **Measured:** `argv.json` went from 798 to 799 bytes at 11:14:07, 2 s after the dedicated instance launched (the VS Code suite ran 11:14:05–11:14:24). Earlier writes: 2026-11-29 21:50 (799 bytes, during that evening's dedicated-instance runs) and 2026-11-30 10:31 (798 bytes, when no test was running).
  - **The code** (read-only, in the installed VS Code's `mainImpl.js`): on every start, `updateCrashReporterEnablement` reads `argv.json` and, if `"enable-crash-reporter"` differs from what that instance's telemetry setting implies, rewrites it. `argv.json` lives in `~/.vscode`, which `--user-data-dir` doesn't move; the test settings set telemetry "off". *(Corrected 2026-11-30: an earlier version of this note guessed the file's previous content and the effect on the learner's VS Code. Neither was verified, so both were removed. The file's content is never read.)*
  - **Effect:** a write to the learner's real `argv.json` (size 798 → 799 bytes). Nothing was opened in the learner's VS Code, and no code or context left the laptop.
  - **Why the earlier "unchanged" check missed it:** its "before" snapshot was taken after an earlier run had already written `false`.
  - **Fixed by the approved follow-up**, below: a portable copy of VS Code just for tests. *(The first idea, matching the telemetry level, was rejected: it would need reading `argv.json`, and the jump-list and Recent code paths would still run.)*
- (b) Before D1, the stop suite's Full review reviewed whichever of the learner's real lesson files was newest (finding P9, inside a test).
- (c) The new tests found two bugs in Step 1's own code before the step was finished: `state: null` was treated as "live" (now 400), and two terminal runs in the same millisecond were ordered by window order (now a receive counter decides).
- (d) Pre-existing, not fixed: `tests/bridge.test.js` leaves one empty `kiritan-bridge-*` folder in the system temp folder per test (14 per `npm test`; 1,110 have accumulated). The new tests leave none.

## VS Code test isolation follow-up (2026-11-30, Phases A + B, approved separately; not committed)

**Investigation** (read-only, in the installed VS Code 1.148.0's own code; nothing launched):
- Where `argv.json` lives: `$VSCODE_PORTABLE/argv.json`, else `<home>/.vscode/argv.json` (both in the start-up code and in the main process). VS Code creates it there if it's missing.
- Portable mode needs a product.json with no `"target"`. The installed copy has `"target": "user"`, so VS Code deletes `VSCODE_PORTABLE`.
- Guarded by `isPortable` (skipped by a portable copy): Windows Recent items (add/clear), the taskbar jump list, the `vscode://` handler, a separate taskbar id (`….Portable`), logs and temp.
- Observed, read-only metadata:
  - a jump-list file was written at 11:14:10, during the old instance's run. Which app it belongs to wasn't verified;
  - the `vscode://` registry key was last written 2026-06-09, so it wasn't rewritten;
  - the learner's Recent items hold 20 `_e2e-vscode-*` folder shortcuts from 2026-11-28 06:40 to 2026-11-29 21:27, the `code -r` era. They are left untouched, by decision.

**Phase A: the setup** (`npm run setup:vscode-test`; a dry run unless `--yes`).
- Pinned to version 1.148.0 and commit `661626d0e72f97806550790a98fb87116c9db825`, the same as the installed VS Code.
- The dry run fetched only the 425-byte release details and a `HEAD` request (a guard recorded 0 program starts). It reported:
  - the ZIP is 405.7 MB, with published SHA-256 `56ee0e1f…abc7`;
  - the destination is `mentor\tools\vscode-test\1.148.0`.
- **First install: every check passed, but the final folder move failed with `EPERM`.** That was most likely Windows (antivirus) still holding a new file; not proven. Everything was cleaned up.
- After the learner's approval, a 30 s retry was added (only for EPERM/EACCES/EBUSY; the old copy is put back if a replace fails), with 2 tests.
- **Second install: succeeded.** It waited about 0.5 s for the move. The install started exactly 2 programs, `tar.exe` and PowerShell (`Get-AuthenticodeSignature`). The ZIP held 3,300 files, 1,141.3 MB unpacked.
- **Independent verification afterwards:**
  - the recorded SHA-256 equals Microsoft's published value, fetched again;
  - `product.json` has 1.148.0, the pinned commit, quality stable and no `"target"`;
  - all 10 core files match the checksums in `product.json`;
  - `Code.exe` has a Valid signature from "CN=Microsoft Corporation, O=Microsoft Corporation";
  - `data\` is empty;
  - 3,301 files (3,300 plus the marker), with no links;
  - `code.cmd` starts `"%~dp0..\Code.exe"`;
  - its file ID differs from the installed `Code.exe`.
  - No runtime code registers the `appx` package.

**Phase B: the launcher** (`tests/e2e/vscode-instance.mjs`) and the monitor (`tests/e2e/normal-vscode.mjs`): described in CLAUDE.md, M2, "The fix".

| Layer | Result |
|---|---|
| `tests/setup-vscode-test.test.js` | **23 pass** (21 + the 2 retry tests) |
| `tests/vscode-launcher.test.js` | **25 pass**, including a read-only check of the real copy (files, marker, product.json, signature) |
| Unit total | **490 tests: 489 pass, 0 fail, 1 skipped** |
| Deliberate breaks, setup | no SHA-256 check, no ZIP-name check, `"target"` accepted, no overwrite guard: each red; restored by hash |
| Deliberate breaks, launcher | no `argv.json` wait (3 fail-closed tests red); no `VSCODE_PORTABLE` (8 red); inherited `VSCODE_*` kept (the session's own variables made every start refuse); no "must be the portable copy" check (the wrong-path test red); restored by hash |
| Real VS Code suite with the new launcher | **Not run yet.** The learner's normal VS Code (18 processes) was running: it hosts this Claude Code session. Step 5.2 of the approved procedure requires it closed |

**Guaranteed by code (unit-tested; checked before every launch):**
- only the verified copy is started, with no other program and no fallback;
- every data path and the home folder are inside the run's temp folder, and none at or inside the learner's `.vscode`, `%APPDATA%\Code` or a VS Code install;
- no inherited VS Code or Electron variables;
- the TEST bridge file only;
- **fail closed:** no `argv.json` in the run's `portable/` within 20 s means the process tree is killed and the run fails.

**By construction** (VS Code 1.148.0's code, enforced by the pinned commit): a portable instance puts `argv.json` in `VSCODE_PORTABLE` and skips Recent items, jump lists and the `vscode://` handler.

**Observations only** (per run, metadata): the real `argv.json` size and time; change notifications in `~/.vscode`; the extensions, fixture-named Recent items and jump-list files; `%APPDATA%\Code`.

**Unresolved limitation:** nothing enforces this at the operating-system level. The test VS Code runs as the learner's Windows user.

*(Afterwards, the learner ran the real VS Code suite with the new launcher themselves and reported it passing, with every normal-user location unchanged.)*

## Step 2 (2026-11-30): extension 0.5.0, protocol 2 (not committed)

| Layer | Result |
|---|---|
| Unit total | **519 tests: 518 pass, 0 fail, 1 skipped** = 490 + 7 (`workcontext.test.js`, Step 2 provenance) + 10 (`kiritan-vscode/test/lib.test.js`) + 12 (`tests/extension-protocol.test.js`, the extension's own lib against the real bridge) |
| Window: stop / teach / smoke / voice / cloud / code / build / audit / sandbox / layout / cleanup | **19 / 19 / 15 / 29 (+1 timing line) / 17 / 28 / 25 / 13 / 10 / 15 / 6 ✔, all exit 0: 11 suites, 196 checks** (unchanged) |
| **Real VS Code (portable copy, extension 0.5.0 from source)** | **30 ✔, exit 0** (24 before + 6 new); details below |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |
| Audit chain (the learner's real log) | **18 records**, signed and chained; the anchor matches #18 |

**Real VS Code run** (2026-11-30 15:56:29–15:56:57; 28 s):
- `argv.json` was created in the run's own `portable\` folder.
- 4 contexts, all protocol 2 and all from the test workspace: `live, live, live, unshared`.
- 1 focus message.
- 7 requests, all answered 200 (nothing refused, so the extension's URI, hash and size matched the core's checks in real VS Code).
- **Opening `.env` made Kiritan forget the active file 1,604 ms after the open command.** This time includes starting VS Code's command line and VS Code opening the file, so it is NOT a measurement of acceptance criterion 6 (≤ 1 s from the switch); that's for Step 4's measurement.
- The `.env` arrived as `unshared` with no path; its content reached neither Kiritan's window nor a question's AI request, and neither did the previous `hello.js`.
- Normal-user checks: the real `argv.json` (size and time), `~/.vscode` (0 change notifications), extensions, fixture-named Recent items, jump lists and the top level of `%APPDATA%\Code`: all unchanged. The real bridge file never appeared.
- The test VS Code and its profile are gone.

**Whole validation** (unit → 11 window suites → DB → audit → real VS Code):
- 133 code files were unchanged throughout.
- Real-data snapshots, the window's web storage and the VS Code extensions list are unchanged.
- The watcher saw only Electron's `lockfile` (36 events).
- No Kiritan or test VS Code process is left, and no run folder. The portable copy's own `data\` is still empty.
- The fixture is removed; `_e2e-vscode-mwzmll5b` is kept.
- Battery 79%, on battery. The learner's normal VS Code (17–18 processes, which hosts this session) was open throughout.

**Deliberate breaks** (each restored; the three files were checked by hash afterwards):

| Break | Red |
|---|---|
| Extension channel sends without waiting for the previous message | the channel's ordering test (lib). The bridge-level "fired at once" test stayed green: on localhost the parallel requests still arrived in order that time, so the unit test is the real guard |
| An unshared state also sends the file's path | the describeEditor test (lib) and the bridge-level transitions test |
| No content-hash check (core) | provenance (unit) and "altered after the extension built it" (bridge-level) |
| Unshared/none keep the previous file (core) | R8 (unit + bridge), unshared/none clearing, paused, the transitions test, the window-close test, the typed-question test |
| Too-broad workspace claims accepted (core) | the workspace-claims test |

### Changed checks (Step 2)
- `tests/workcontext.test.js`:
  - the `live()` helper adds the URI, SHA-256 and size;
  - the R10 context payload got the same fields, so only the envelope is wrong;
  - three tests got content that really contains their selection or problem lines ("unshared and no-editor…", "selection lineage", "unknown fields…"). The last one also expects the new `bytes` and `workspaceFolder` keys.
- `tests/workcontext-bridge.test.js`: the `context()` helper adds the URI, SHA-256 and size.
- `tests/bridge.test.js`: a `/stats` context entry now also has `protocol` and `state`.
- `tests/e2e/vscode.e2e.mjs`:
  - it sets `KIRITAN_TEST_FOCUS=assume-focused`;
  - the foreign-context check accepts no-file states, as long as their workspace is the fixture;
  - +6 checks: the `.env` clears the file, its content isn't in the window, a question attaches neither file, protocol 2 throughout, `.env` as `unshared` with no path, focus reported.
- The extension's existing `lib.test.js` checks are unchanged (`hashContext` now covers the state, and the old fingerprint test still holds).

### Manual checklist: two real VS Code windows (can't be scripted: the test can't move the operating system's focus)
After installing 0.5.0 (`cd kiritan-vscode && node scripts/package.mjs && code --install-extension dist/kiritan-vscode-0.5.0.vsix --force`, then reload VS Code), with Kiritan running:
1. Open two VS Code windows on two different folders, each with a `.js` file. Click into window A. Kiritan's Code tab shows A's file.
2. Click into Kiritan's window and ask "what does this do?". The answer is about A's file (losing focus to Kiritan doesn't change the window).
3. Click into window B. Kiritan shows B's file. Click into Kiritan again: it stays on B.
4. In B, open a `.env` (or press Ctrl+N for an untitled file). Ask a question: no file is attached. (The Code tab may still show B's old text until Step 4.)
5. Close window B. Ask a question: no file is attached, and A is NOT used, until you click into A.
6. Reload window A (Ctrl+Shift+P → "Developer: Reload Window"): the Kiritan output panel shows a new session id; A's file comes back once it's focused.

## Step 3 (2026-11-30): context assembly, recipes, budgets, lesson-check cache (not committed)

| Layer | Result |
|---|---|
| Unit total | **540 tests: 539 pass, 0 fail, 1 skipped** = 519 + 21 (`tests/context-assembly.test.js`) |
| Window: stop / teach / smoke / voice / cloud / code / build / audit / sandbox / layout / cleanup | **19 / 19 / 15 / 29 (+1 timing line) / 17 / 28 / 25 / 13 / 10 / 15 / 6 ✔, all exit 0: 11 suites, 196 checks** (unchanged) |
| Real VS Code (portable copy, extension 0.5.0 from source) | **30 ✔, exit 0** |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |
| Audit chain (the learner's real log) | **18 records**, signed and chained; the anchor matches #18 |

### Measured on gemma3:4b (Ollama 0.40.19, through the local Ollama, synthetic text only)
**Characters per token**, from the difference between two prompt sizes (so the chat-template overhead cancels out):

| Text | Characters per token |
|---|---|
| numbered code | **2.54** |
| terminal output | 2.57 |
| plain code | 2.82 |
| English prose | 4.68 |

`CHARS_PER_TOKEN = 2.5`, the lowest, so an estimate never undercounts. The plan's working assumption of 3.5 undercounted code by about 38%. The question prompt's fixed parts are 1,130 characters, 289 real prompt tokens.

**An oversized prompt.** A 4,745-token prompt with `num_ctx` 4096 was **refused**: "the prompt is longer than the context length…", no answer at all. A 3,779-token prompt with room for 500 answer tokens got its answer cut at the limit (`done_reason: "length"`). So every request keeps prompt ≤ (`num_ctx` − answer tokens) × 0.9.

**The real fit of the worst-case assembled prompts** (`measure-fit.mjs` in the session scratchpad):
- the real `WorkContext.assemble` and `prompts.js`, in a temp folder that was removed afterwards; no Mentor, no app state, no test helpers;
- a 900-line file, an 8,000-character selection, 15 problems, a 15,000-character terminal output, a long lesson text and long evidence, plus the longest possible question.

| Prompt | Estimate | Real prompt tokens | Room before the answer | Used | Answer |
|---|---|---|---|---|---|
| typed question (4096 / 500) | 3,055 | **2,263** | 3,596 | 63% | `stop` |
| Learning review (4096 / 500) | 3,210 | **2,195** | 3,596 | 61% | `stop` |
| Engineering review (8192 / 1600) | 5,917 | **4,012** | 6,592 | 61% | `stop` |
| terminal explain (4096 / 500) | 3,252 | **2,817** | 3,596 | 78% | `stop` |

No request was refused and no answer was cut. The estimate is about 25–45% above the real count, as intended. Before Step 3, the same P11 scenario estimated more than 4,096 tokens and would have been refused by Ollama: no answer at all.

### Budgets (per request; `SOURCE_CAPS` + recipe overrides)
**The room.** Room = (`num_ctx` − answer tokens) × 0.9 − the prompt's own fixed parts (rules, template, the question), measured from the real prompt builders for each request. The sources then take their caps in this order:

| Source | Cap |
|---|---|
| problems | 10, ≤ 1,500 characters and ≤ 10% of the room |
| terminal | ≤ 1,500 characters and 20%; the END is kept. Terminal explain: 3,000 and 50% |
| lesson text | ≤ 2,000 characters and 20%; review: 15% |
| evidence | ≤ 1,500 characters and 15%; review: 2,500 and 30%. The check's first line and the end of its output come first, then tests, then the code reader |
| file | what's left: up to 300 lines around the selection, cursor, problem or error line, with "lines … not shown" markers; lines over 400 characters are cut and marked |

**Selections.** A selection inside the shown window is named by its lines, not repeated. One outside it is cut to ≤ 4,000 characters and 30% of the room.

**Code with me** needs the whole file to fit (or refuses).

**Every cut** is recorded in the result's `truncated` (source, original and included sizes) and marked in the prompt.

### The lesson-check cache (D5, C3)
- **Scope:** typed questions only.
- **Key:** file + SHA-256 of the exact content + `checkSettings()` (`runLessonFiles`, timeout, node path, the sandbox's state and tier).
- **Size:** at most 20 entries, the least recently used dropped first; memory only.
- **Labels:** a hit is labelled "cached from HH:MM (content unchanged since)" in the window and "Cached check from HH:MM … It was NOT run again now." for the AI.
- **No proof:** `provedWorking` is false for it, so the fact-checker removes "fixed/works" claims.
- **Always fresh:** Review, Run tests, Debug and the re-check.
- **Found while testing:** the sandbox's background self-test finishing changes the key once (a real settings change). Tests that compare runs wait for `mentor.sandboxChecking` first.

**Whole validation** (unit → 11 window suites → DB → audit → real VS Code):
- 134 code files were unchanged throughout.
- Real-data snapshots, the window's web storage and the VS Code profile metadata are unchanged.
- The watcher saw only Electron's `lockfile` (36 events).
- No process or run folder is left, and the portable copy's `data\` is still empty.
- Battery 45%, on battery. The learner's normal VS Code was open.

**Deliberate breaks** (two batches; each restored, and the five files were checked by hash afterwards):

| Break | Red |
|---|---|
| `assemble` ignores `exclude` | the exclusion integration test |
| No budget for the file window | P11, budgets, truncation metadata |
| The cache never hits | P12, the cache-capacity test, CB2 (needs the hit), the settings test |
| Cached evidence counted as proof | CB3 (the AI's "you fixed it" survived), the cached-label unit test |
| The planner sends the project tree again | the planner test (outside project) |
| No eligibility re-check for the terminal task | the ineligible-terminal unit test, the exclusion integration test |
| Debug pairs a terminal error with the open file | P8 |

### Changed checks (Step 3)
- `m2-characterization.test.js`:
  - P8 is now "fixed" (paired with the error's own file, other.js);
  - P11 and P12 are rewritten as "M2 Step 3 (…, fixed)" with controls;
  - P13's title notes the tree left the planner's prompt (the checkbox: Step 4).
- `bridge.test.js`:
  - the terminal auto-explain test sends the editor's workspace first (D2 eligibility);
  - "Review checks the UNSAVED content" sends it as context, and a command's own copy is ignored;
  - "files outside CODE_HERO" now need to be the shared active file, not a command's copy.
- `planner.test.js`: the outside-project plan is still made inside it, but the AI gets only the goal.
- `m1-drills.test.js` drill 3: the terminal and 💡 problem jobs get real, eligible context (a registered run, a current problem). All its privacy assertions are unchanged and pass.
- `workcontext.test.js`: one test title now says file contents come through core's reader.
- Extension `lib.test.js`: +1 static check (Review/Explain/Teach/Guided send the context first).
