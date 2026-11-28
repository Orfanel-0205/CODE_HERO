# M1 Test Baseline

**Rule:** every number here was measured by running the suite. None is copied from an older report. Rerun the same commands after every M1 step. Plan: [m1-plan.md](m1-plan.md).

**Environment (Step 0):** Windows 11 Home (build 26200), display 1536×864 at 125% scaling · Node v24.16.0 · Electron 45.2.3 · Ollama running (gemma3:4b) · VOICEVOX started by Kiritan (`autoStart`) · PostgreSQL 18.4 · VS Code with the Kiritan extension v0.4.0 · sandbox T1 + T2 (firewall rules set up in M0 Step 6) · `config.json` without a `cloud` section (Groq on when keyed; window tests use fake Groq and fake Ollama except smoke).

## Commands

| Layer | Command |
|---|---|
| Unit (Kiritan + VS Code extension) | `npm test` (from `mentor/`) |
| Window suites (9) | `npm run test:e2e`, or each `node tests/e2e/<name>.e2e.mjs`: stop, teach, smoke, voice, cloud, code, build, audit, sandbox. **Kiritan must be closed.** |
| Real VS Code | `node tests/e2e/vscode.e2e.mjs` |
| Real database | `db.test.js` with `MENTOR_TEST_DATABASE_URL`, through a script that reads the URL from `mentor/.env` and redacts it from all output |

"✔" counts are **checks inside a suite**, not separate test cases.

## Step 0 (2026-11-28, at tag `m0` = `d087505`, no code changed)

| Layer | Result |
|---|---|
| Unit total | **255 tests: 254 pass, 0 fail, 1 skipped** (the skipped one is the real-database test) |
| Window: stop / teach / smoke / voice / cloud | **14 / 19 / 11 / 26 (+1 timing line) / 10 ✔**, all exit 0 |
| Window: code | **26 ✔, exit 0, in a separate rerun at the default window size.** In the full pass: 5 ✔, exit 1 (see note 1) |
| Window: build / audit / sandbox | **21 / 13 / 10 ✔**, all exit 0 (sandbox with T2) |
| **Window total** | **9 suites, 150 checks, all pass** (code counted from its rerun) |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | **8 tests: 8 pass**, including the real PostgreSQL test; the password never appeared in the raw output |

**Same as the final M0 baseline** (255 unit; 9 suites / 150 checks; 8 / 8).

### Notes
1. **The code suite's failure came from the saved window size, not from Kiritan's code.**
   - The failing check: "the Accept button is on screen without scrolling".
   - The window tests read the same `mentor/cache/window.json` as the everyday app, and it held `width: 381`: the real Kiritan window had been resized since the M0 run. No test changes the window size (checked with grep).
   - (No test resizes the window: re-checked with plain `grep` over `tests/` and `app/` during the fix, because the first search's file filter had skipped `tests/`.)
   - At 381 px the bottom buttons wrap onto a fifth row, and the proposal's Accept button is pushed below the visible area. That shows in `e2e-code-failure.png` (484 px wide at 125%), while `e2e-code-proposal.png` at the default 460 is 580 px wide.
   - **Rerun:** `window.json` was copied aside, the code suite ran at the default size (26 ✔, exit 0), and `window.json` was put back byte for byte (same SHA-256 before and after).
   - **Two real findings follow** (m1-plan.md, Step 0 finding 5): the window tests aren't isolated from the learner's window size, and at narrow widths a new proposal's Accept button needs scrolling in the real app too.
2. Smoke took 157 s (the real gemma3:4b model load on first use).
3. Side effects, as in M0: window tests overwrite the screenshots in `bench/results/` (ignored by Git) and create and delete temporary `_e2e-*` folders.

## Test-isolation fix, before Step 1 (2026-11-28, approved by the learner as a separate fix)

**Change:** window tests get their own `window.json` and their own web storage (`MENTOR_WINDOW_FILE`, `MENTOR_SESSION_DATA_DIR`, set by `tests/e2e/cdp.mjs`; read by `app/main.js` only when set). No UI behavior changed.

| Layer | Result |
|---|---|
| Unit total | **255 tests: 254 pass, 0 fail, 1 skipped** (unchanged; `app/main.js` and `cdp.mjs` have no unit tests) |
| Window: stop / teach / smoke / voice / cloud | **14 / 19 / 11 / 26 (+1 timing line) / 10 ✔**, all exit 0 |
| Window: code | **28 ✔**, exit 0, **in the full pass, with the learner's real `window.json` still at 381 px** (26 + 2 new checks: the test window starts from defaults; the learner's window settings are unchanged after the run) |
| Window: build / audit / sandbox | **21 / 13 / 10 ✔**, all exit 0 |
| **Window total** | **9 suites, 152 checks, all pass in one uninterrupted pass** |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | not rerun: the fix doesn't touch `db.js` or its test |

**The learner's settings, measured around the whole run:**
- The fingerprint of `cache/window.json` + `%APPDATA%\code-hero-mentor\Local Storage` was the same before and after all 10 suites (`0f8de15f…`).
- The files' timestamps didn't change (15:31:48 and 15:35:18, both from before the fix).
- No test temp folders were left in `%TEMP%`.

**Evidence that the problem was real, from before the fix:**
- The learner's localStorage file was last written at 15:35:18, during the Step 0 code-suite rerun, while the real Kiritan was closed.
- Two tests write `collapsed = "0"`, and the code suite's ✍ Code click saves `codeRow`.
- **Earlier test runs (M0 and Step 0) may therefore have reset the learner's collapsed-panel and Code-row settings.** The window size was always restored or rewritten with the same value.

**Measured with a probe before adding the checks:** the default window reports `outerWidth` 464 (460 plus Windows' invisible border; at 125% that's M0's 580 px screenshots); fresh web storage has `collapsed` and `codeRow` = null; the storage really lands in the test's temp folder and is deleted at quit.

## After Step 1 (2026-11-28): the OpenAI-compatible adapter, Groq as a preset

| Layer | Result |
|---|---|
| Unit total | **273 tests: 272 pass, 0 fail, 1 skipped** (measured on the final Step 1 code) = 255 + 18 new in `openai-compatible.test.js` (11 Groq characterization tests, 7 generic tests) |
| Before the extraction | the 5 unit files that use the fake Groq: **47/47** with the new generic fake; the 11 characterization tests against the **old** `cloud.js`: **10 pass, 1 fail** (the split-`<think>` bug, m1-plan Step 1 finding 1) |
| Window: stop / teach / smoke / voice / cloud / code / build / audit / sandbox | **14 / 19 / 11 / 26 (+1 timing line) / 10 / 28 / 21 / 13 / 10 ✔**, all exit 0 |
| **Window total** | **9 suites, 152 checks, all pass** in one clean pass (the same as before Step 1) |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | not rerun: Step 1 doesn't touch `db.js` or its test |

Notes:
- **The counted window pass is a clean rerun.** During the first pass I renamed a setting in `providers/` (finding 2), so that pass (also 152 ✔ + VS Code 8) only counts as a sanity check. For the clean rerun, the SHA-256 of `providers/*.js` and `cloud.js` was recorded before and after: identical.
- The learner's window-settings fingerprint was the same before and after both passes.

## After the Accept-button fix (2026-11-28): the current baseline

| Layer | Result |
|---|---|
| Unit total | **273 tests: 272 pass, 0 fail, 1 skipped** (unchanged; the fix is CSS and a window suite) |
| Window: stop / teach / smoke / voice / cloud / code / build / audit / sandbox | **14 / 19 / 11 / 26 (+1 timing line) / 10 / 28 / 21 / 13 / 10 ✔**, all exit 0 |
| Window: layout (new, `tests/e2e/layout.e2e.mjs`) | **14 ✔**, exit 0: 460 px and 380 px launches; title + Accept on screen; while pinned the band is solid and reaches the bottom edge; not pinned, no band; nothing hidden at the end of the card; the blocked card's title + 🔑 Move + Reject at 380 px |
| **Window total** | **10 suites, 166 checks, all pass** in one pass (`npm run test:e2e` now runs 10) |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | not rerun (nothing it uses changed) |

Notes:
- `style.css` had the same SHA-256 before and after the pass, and the learner's window-settings fingerprint was unchanged.
- **Red first:** with the committed `style.css` (no fix), the layout suite failed at 380 px ("title AND Accept on screen").
- Screenshots looked at: `e2e-layout-460-proposal.png`, `e2e-layout-380-proposal.png`, `e2e-layout-380-blocked.png` and the code suite's `e2e-code-gate.png` (the lessons card in the same panel, not pinned at 460 px).

## After Step 2 (2026-11-29): Ollama adapter, registry, router (today's routing), network guard

| Layer | Result |
|---|---|
| Unit total | **291 tests: 290 pass, 0 fail, 1 skipped** = 273 + 11 in `router.test.js` + 7 in `network-guard.test.js`. **`npm test` now runs with the network guard**, and no existing test reached a non-local address (after the "own address" fix, m1-plan Step 2 finding 1). |
| Before the router existed | the 5 routing characterization tests against the **old** `core.js`: **5/5 pass** |
| Window: stop / teach / smoke / voice / cloud / code / build / audit / sandbox / layout | **14 / 19 / 11 / 26 (+1 timing line) / 10 / 28 / 21 / 13 / 10 / 14 ✔**, all exit 0 |
| **Window total** | **10 suites, 166 checks, all pass** in one pass (the same as before Step 2) |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | **8 tests: 8 pass**, including the real PostgreSQL test; the password never appeared in the raw output |

Notes:
- One SHA-256 over `core.js`, `cloud.js`, `providers/*.js`, `app/*.js` and `app/style.css` was the same before and after the window pass (nothing the app loads changed during it).
- The learner's window-settings fingerprint was unchanged (`0f8de15f…`).
- Red check: without `--import`, the guard's wiring test fails (so it really checks `npm test`'s setup).
