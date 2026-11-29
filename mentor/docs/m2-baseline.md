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
