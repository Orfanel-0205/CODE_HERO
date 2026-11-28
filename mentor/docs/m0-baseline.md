# M0 Test Baseline (before any M0 code change)

**Measured:** 2026-11-28, on the learner's laptop, by running every suite. No count here is copied from an older report.

**Environment:** Windows 11 Home (build 26200) · Node v24.16.0 · Electron 45.2.3 · Ollama running (gemma3:4b, 100% GPU) · VOICEVOX (GPU mode) · PostgreSQL 18.4 · VS Code with the Kiritan extension v0.4.0.

## Results

| Layer | Command | Result |
|---|---|---|
| Unit: Kiritan | `node --test tests/*.test.js` | **165 tests: 164 pass, 0 fail, 1 skipped** |
| Unit: VS Code extension | `node --test ../kiritan-vscode/test/*.test.js` | **8 tests: 8 pass** |
| **Unit total** | `npm test` | **173 tests: 172 pass, 0 fail, 1 skipped** |
| Window: stop | `node tests/e2e/stop.e2e.mjs` | **14 ✔**, exit 0 |
| Window: teach | `node tests/e2e/teach.e2e.mjs` | **19 ✔**, exit 0 |
| Window: smoke (real AI + voice) | `node tests/e2e/smoke.e2e.mjs` | **11 ✔**, exit 0 (see note 1) |
| Window: voice | `node tests/e2e/voice.e2e.mjs` | **26 ✔** + 1 timing line (⏱), exit 0 |
| Window: cloud | `node tests/e2e/cloud.e2e.mjs` | **10 ✔**, exit 0 |
| Window: code | `node tests/e2e/code.e2e.mjs` | **15 ✔**, exit 0 |
| Window: build | `node tests/e2e/build.e2e.mjs` | **21 ✔**, exit 0 |
| **Window total** | `npm run test:e2e` (these 7) | **7 suites, 116 checks, all pass** |
| Real VS Code | `node tests/e2e/vscode.e2e.mjs` | **8 ✔**, exit 0 |
| Real database | `db.test.js` with `MENTOR_TEST_DATABASE_URL` (password-hiding script) | **8 tests: 8 pass**, including the real PostgreSQL test; the password never appeared in output |

"✔" counts are **checks inside a suite**, not separate test cases.

## Notes

1. **Smoke needs Ollama running.** The first baseline run failed with `Timed out waiting for: ready` (Ollama wasn't running; GPU memory stayed near 0). It's a missing precondition, not a regression. With Ollama started, smoke passed 11/11. M0 Step 0 added a clear precondition message to the smoke suite.
2. **Corrections to earlier reports:**
   - Phase 1 said "8 window test suites". The truth: **8 end-to-end suite files = 7 window suites (`npm run test:e2e`) + 1 real VS Code suite**, run separately.
   - Phase 4.6 said "Voice 27/27". The truth: **26 checks + 1 timing line**.
3. The skipped unit test is the real-database test. It skips on purpose without credentials and runs when `MENTOR_TEST_DATABASE_URL` is set (see the real database row).
4. Side effects of running the suites: window tests overwrite the screenshots in `bench/results/` (generated, ignored by Git) and create and delete temporary folders (`lessons/**/_e2e-*`, `projects/*e2e*`). The VS Code suite opens a throwaway copy of the print bug in VS Code.

## After Step 0 (2026-11-28)

| Layer | Result |
|---|---|
| Unit total | **193 tests: 192 pass, 0 fail, 1 skipped** (measured) = 173 + 20 new (13 in `privacy.test.js`, 7 in `secret-scan.test.js`) |
| Smoke, Ollama running | **11 ✔**, exit 0 (unchanged) |
| Smoke, Ollama unreachable (simulated with `MENTOR_OLLAMA_URL=http://127.0.0.1:9`) | clear message *"Ollama isn't running…"*, exit 1 after **0.3 s** (before: a vague 3-minute timeout) |
| Other window suites, real VS Code, real database | not rerun: Step 0 changed no app code (new modules aren't used yet; only test files, `.gitignore`, `.gitattributes`, the hook and an npm script changed) |

## After Step 2 (2026-11-28)

| Layer | Result |
|---|---|
| Unit total | **210 tests: 209 pass, 0 fail, 1 skipped** (measured on the final code) = 193 + 17 new (`secrets-flow.test.js` 8, `privacy.test.js` +7, `secret-scan.test.js` +1, plus the binary test extended) |
| Window: stop / teach / smoke / voice / cloud | **14 / 19 / 11 / 26 / 10 ✔**, all exit 0 (unchanged) |
| Window: code | **26 ✔**, exit 0 (15 + 11 new: the 🔑 review note, the blocked card with no Accept, the Move button on screen, the masked diff, Groq never got the key, Move → `.env.example`, Accept writes `process.env`, no `.env` written) |
| Window: build | **21 ✔**, exit 0 (needed `GIT_CEILING_DIRECTORIES`, see m0-plan Step 2 finding 7) |
| **Window total** | **7 suites, 127 checks, all pass** in one uninterrupted final pass |
| Real VS Code | **8 ✔, exit 0, after a VS Code reload.** Before the reload: 5 ✔, exit 1, twice. The 3 checks about VS Code's `print` problem timed out because VS Code itself reported no "Cannot find name 'print'" for the fixture. Its only hint ("'name' is deprecated") came from the browser (DOM) definitions: VS Code's TypeScript checker wasn't applying the jsconfig. After "Developer: Reload Window" the same test passed unchanged, so the cause was VS Code's state, not Kiritan. |
| Real database | **8 tests: 8 pass**, including the real PostgreSQL test; the password never appeared in the raw output |

Notes:
- The first window pass was **not** counted. A build check failed (finding 7), and while it ran I changed `privacy.js` (finding 5). The second pass hung in the test helper (finding 8). The numbers above come from a third, clean pass of all 7 suites on the final code.
- The smoke output contains one "✖" character inside a passing check (it shows the real `print` error on screen). It isn't a failure.

## After Step 3 (2026-11-28)

| Layer | Result |
|---|---|
| Unit total | **229 tests: 228 pass, 0 fail, 1 skipped** (measured) = 210 + 19 new in `audit.test.js` |
| Window: stop / teach / smoke / voice / cloud / code / build | **14 / 19 / 11 / 26 / 10 / 26 / 21 ✔**, all exit 0 (unchanged) |
| Window: audit (new, `tests/e2e/audit.e2e.mjs`) | **13 ✔**, exit 0: the Today line; a tampered log is red, recording pauses, and log + anchor are unchanged; a folder that isn't restricted gives a short warning |
| **Window total** | **8 suites, 140 checks, all pass** (`npm run test:e2e` now runs 8) |
| Real VS Code | **8 ✔, twice in a row**, after giving each run a new fixture folder. The first attempt in the full run was 5 ✔: the same stale-tab problem as in Step 2, now understood and fixed (m0-plan Step 3, finding 6). |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |

## After Step 4 (2026-11-28)

| Layer | Result |
|---|---|
| Unit total | **245 tests: 244 pass, 0 fail, 1 skipped** (measured) = 229 + 16 new in `sandbox.test.js` (real sandboxed Node processes, about 10 s) |
| Window suites, real VS Code, real database | **not rerun**: Step 4 added three new files (`sandbox.js`, `sandbox/no-network.cjs`, `tests/sandbox.test.js`) and **no app file imports them yet** (checked with grep). That's the same reason Step 0 skipped them. Step 5 switches the callers over, so it reruns everything. |

## After Step 5 (2026-11-28): the sandbox switched on

| Layer | Result |
|---|---|
| Unit total | **248 tests: 247 pass, 0 fail, 1 skipped** (measured 3 times) = 245 + 3 new fail-closed / blocked tests in `verify.test.js`; lesson runs, exercise tests and Kiritan's code checks now run in real sandboxes |
| Window: stop / teach / smoke / voice / cloud / code / build / audit | **14 / 19 / 11 / 26 / 10 / 26 / 21 / 13 ✔**, all exit 0 (unchanged counts; teach, smoke and code now run lesson code in the sandbox) |
| Window: sandbox (new, `tests/e2e/sandbox.e2e.mjs`) | **9 ✔**, exit 0: the self-test line; a blocked write (nothing written); the sandbox label; fail closed (red line, the file really didn't run) |
| **Window total** | **9 suites, 149 checks, all pass** in one uninterrupted pass (`npm run test:e2e` now runs 9) |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |

## Final M0 baseline (after Steps 6–7, 2026-11-28, with T2 set up on this laptop)

| Layer | Result |
|---|---|
| Unit total | **255 tests: 254 pass, 0 fail, 1 skipped** (measured) = 248 + 6 in `firewall.test.js` + 1 retention test in `audit.test.js` |
| Window: stop / teach / smoke / voice / cloud / code / build / audit | **14 / 19 / 11 / 26 / 10 / 26 / 21 / 13 ✔**, all exit 0, in one pass, with the sandbox using T2 (its own `node.exe` + the firewall checks) |
| Window: sandbox | **10 ✔**, exit 0, **in a separate rerun**. In the full pass it stopped at its first check, because its text check only knew the T1 wording ("…boundary)") and T2 adds "; plus a firewall rule …". Only the test file changed: it now accepts both, and **requires** the T2 wording when T2 is set up (+1 check). |
| **Window total** | **9 suites, 150 checks, all pass** |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |

## Before M0 → after M0

| Layer | Before (start of the day) | After M0 |
|---|---|---|
| Unit | 173 (172 pass, 1 skipped) | **255 (254 pass, 1 skipped)** |
| Window | 7 suites, 116 checks | **9 suites, 150 checks** |
| Real VS Code / real DB | 8 / 8 | 8 / 8 |

Rerun this baseline with the same commands before and after every M0 step.
