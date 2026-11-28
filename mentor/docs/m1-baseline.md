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
   - At 381 px the bottom buttons wrap onto a fifth row, and the proposal's Accept button is pushed below the visible area. That shows in `e2e-code-failure.png` (484 px wide at 125%), while `e2e-code-proposal.png` at the default 460 is 580 px wide.
   - **Rerun:** `window.json` was copied aside, the code suite ran at the default size (26 ✔, exit 0), and `window.json` was put back byte for byte (same SHA-256 before and after).
   - **Two real findings follow** (m1-plan.md, Step 0 finding 5): the window tests aren't isolated from the learner's window size, and at narrow widths a new proposal's Accept button needs scrolling in the real app too.
2. Smoke took 157 s (the real gemma3:4b model load on first use).
3. Side effects, as in M0: window tests overwrite the screenshots in `bench/results/` (ignored by Git) and create and delete temporary `_e2e-*` folders.
