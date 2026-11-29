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
- After the review fix to the bridge test (m1-plan Step 2 finding 5): unit **291: 290 pass, 0 fail, 1 skipped** (the test was rewritten, not added). With `bridge.js` mutated to listen on `0.0.0.0`, the test **failed**, as it should.

## Step 3 (2026-11-29): the privacy policy is on

| Layer | Result |
|---|---|
| Unit total | **307 tests: 306 pass, 0 fail, 1 skipped** = 291 + 12 in `policy.test.js` + 4 new in `router.test.js` (with the network guard) |
| Window: stop / teach / smoke / voice / cloud / code / build / audit / sandbox / layout | **14 / 19 / 11 / 26 (+1 timing line) / 15 / 28 / 22 / 13 / 10 / 15 ✔**, all exit 0 |
| **Window total** | **10 suites, 173 checks, all pass** in one pass (166 + cloud 10 → 15, build +1, layout +1) |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |

Notes:
- One SHA-256 over `core.js`, `cloud.js`, `prompts.js`, `providers/*.js` and the `app/` files was the same before and after the window pass. The learner's window-settings fingerprint was unchanged (`0f8de15f…`).
- Screenshots looked at: `e2e-cloud-destination.png` (🌐 on, ☁ line in blue), `e2e-cloud-destination-code.png` (🌐 on, a question with code: 💻 line), `e2e-layout-460-proposal.png` and `e2e-layout-380-proposal.png` (the destination line on one line; title + Accept visible).

### Step 3: changed checks (every expectation the policy changed)
The policy deliberately changes where requests go, so these checks were changed on purpose. None was deleted to make a run pass.

| File | What changed |
|---|---|
| `router.test.js` | The 5 Step 2 characterization tests now state the new policy, each noting the old one ("was: ..."): every task kind, even an unknown one, stays local (was: every non-screen kind went to the cloud); no cloud → `private-code-stays-local` (was: `no-key` first); paused/off only matter for a checked general question; the ☁ label only for a general question. The 2 router tests use the new route fields. **+4 new:** only an opted-in general question goes out; a client with no declared privacy class is never used; `may-train` only with `mayTrainProviders: true` and never for code; `describeDestination` sentences. |
| `cloud.test.js` | The Groq-behavior tests (streaming, 429 pause, broken stream, timeout, Stop, key never shown, fact-checking, Ollama down) now ask **general** questions (the only path to Groq). New checks: a normal question stays local; with Ollama down, a code question explains it needs Ollama. Start-up and Ollama-down messages updated. **2 false positives fixed:** "fact-checked too" and "wrong key" passed without Groq being asked; the fact-check test now asserts Groq answered. |
| `cowork.test.js` | The local model writes every proposal (was: Groq); **every test now ends by checking that Groq received no chat request**; 2 tests renamed ("Groq writes it" → the local model; "Groq down → the local model writes it" → "even while Groq is up"); the model label is `gemma3:4b` (was: ☁ gpt-oss-120b). |
| `planner.test.js`, `gitcoach.test.js` | The local model answers plans, build steps and commit messages; prompts are read from the local request; Groq-got-nothing checks. "The key was removed before anything went to the AI" now checks the local AND the cloud request (it only looked at Groq before). |
| `secrets-flow.test.js` | Review of secrets: the local model gets only placeholders, Groq gets nothing (was: Groq got placeholders). The pasted-secret test now also covers the learner's rule 4: marked general, a question with a secret still stays local, and `route.blocked-by-privacy` / `why: secret` is in the audit log (was: Groq down → Ollama). The provider-echo test uses a general question (at least 1 Groq request: a 400 is retried once without `reasoning_effort`). |
| `policy.test.js` | **New, 12 tests:** questions that must be allowed out and leaks that must stay local (each with its reason; the tables report every wrong row at once), Kiritan's own prompt never trips a check, the normal question template can never pass as general, request-shape attacks, task kinds, who may receive what, plain-words secrets, and `core.js` (per-question opt-in, nothing from the project attached, the preview, the backstop for a forged cloud route, audit labels). |
| `cloud.e2e.mjs` (window) | Rewritten (10 → 15 checks): the local model is loaded at start (was: "the local model wasn't preloaded"); the destination line before sending (💻 normal, ☁ general, 💻 general-with-code); 🌐 turns itself off after each question; a normal question stays local; the 429 fallback now via a general question. |
| `code.e2e.mjs` (window) | 4 checks changed, count unchanged (28): "Groq wrote it" → the local model wrote it and Groq got nothing; "Groq never received the key" → neither the local model nor Groq received it; the lessons gate counts local requests; "reviews and code requests went to Groq" → to the local model, Groq got nothing. |
| `build.e2e.mjs`, `layout.e2e.mjs` (window) | The local model answers; +1 check each: Groq received nothing (21 → 22, 14 → 15). |

### Step 3: gemma3:4b on Code with me, plans and build steps (measured, local Ollama, 1 run each)
With strict mode these run on the laptop. Measured with Kiritan's own prompt builders and the app's settings (engineering context 8,192 tokens), on a realistic shop-API file (59 lines). Two passes; the second saved the full answers so quality was judged by reading them.

| Task | Time | Prompt tokens | Fits 8,192? | Cut off? | Quality (read by hand) |
|---|---|---|---|---|---|
| Code with me: fix `server.js` | 21.5 s / 27.7 s (incl. 7–14 s model load) | 1,201 | yes | no | Parsed (1 file). Removed the bug (`=` in an `if`) but **changed the meaning**: `price !== undefined && price < 0` now *accepts* a missing price (intended: reject it). It compiles; a careful review would reject it. |
| Plan: "a shopping API with products and orders" | 5.3 s / 5.4 s | 578 | yes | no | **Weak:** 1 step (the prompt asks for 4–8), "-- no database" although its own stack says PostgreSQL, migrations as `.js`. The parser read what the model wrote (it isn't a parser bug). |
| Build step 2 (on the planner tests' known-good plan) | 5.6 s | 1,467 | yes | no | Parsed: `src/db.js`, package `pg`, a run line (code content not judged). |

**Conclusion:** the context size is not a problem at these sizes (the largest prompt used 1,467 of 8,192 tokens; nothing was cut or silently dropped). **Quality is the real cost of strict mode:** plans from gemma3:4b are weak and fixes need careful review. Kiritan's checks still run (syntax checks, sandboxed lesson runs, `guards.js`), but a weak answer that compiles still gets through those checks. Not changed in Step 3 (it's a decision for the learner, listed in the report).

## Step 4 (2026-11-29): reliability, the preview rule, decisions A and B

| Layer | Result |
|---|---|
| Unit total | **333 tests: 332 pass, 0 fail, 1 skipped** = 307 + 17 in `reliability.test.js` + 4 in `privacy.test.js` + 1 in `secrets-flow.test.js` + 4 in `planner.test.js` (with the network guard; injected clocks and schedulers, nothing really waits) |
| Window: stop / teach / smoke / voice / cloud / code / build / audit / sandbox / layout | **14 / 19 / 11 / 26 (+1 timing line) / 15 / 28 / 22 / 13 / 10 / 15 ✔**, all exit 0 |
| **Window total** | **10 suites, 173 checks, all pass** in one pass (unchanged: Step 4 added no window checks) |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |

Notes:
- **One full baseline run**, as the learner asked; focused test files during development. One SHA-256 over `core.js`, `cloud.js`, `privacy.js`, `prompts.js`, `planner.js`, `providers/*.js` and the `app/` files was the same before and after the window pass; the learner's window-settings fingerprint was unchanged (`0f8de15f…`).
- **Changed check:** in `openai-compatible.test.js`, HTTP 402 now maps to `payment-required` (was `bad-request`, explicitly marked "M1 Step 4 adds the cost guard" in Step 1), in the Groq table and the generic table.
- **Mutation checks:** without the "a piece arrived" line in `askCloud`, the no-retry-after-first-word test failed (3 requests instead of 1); with the plain-words step switched off in `privacy.js`, the new secrets-flow test failed. Both files were restored byte for byte (same SHA-256).
- **Probe:** every kind of Kiritan prompt (review, ask, explain, terminal, code, commit, guided, problem, plan, general) built with tricky-but-harmless code (`const token = req.headers.authorization;`, `key: 'products-list-v2'`, ...) is unchanged by the plain-words detector; the same text as prose is caught (the control). Now a unit test.
- Screenshot looked at: `e2e-cloud-destination.png` (unchanged look; the renderer change is logic only).

### Step 4: after the learner's final checks (the committed state)
| Layer | Result |
|---|---|
| Unit total | **336 tests: 335 pass, 0 fail, 1 skipped** = 333 + 3 (check 1 unit test, check 1 and check 3 core tests); the secrets-flow Code-with-me test now also reads the undo copy and every saved file after Accept |
| Window | **10 suites, 173 checks, all pass** in one pass (14 / 19 / 11 / 26 +1 timing / 15 / 28 / 22 / 13 / 10 / 15) |
| Real VS Code / real database | **8 ✔ / 8 of 8** (the password never appeared) |

- The new tests were run against the code from before the fixes: check 1 failed (6 chat requests instead of 4), check 3 failed (the waiting health check wasn't cancelled), and the undo-copy assertion failed (the key was in `logs/undo/`). All pass with the fixes.
- The code hash (now including `cowork.js`) was the same before and after the window pass; the learner's fingerprint was unchanged.

### Step 4: the plan prompt on gemma3:4b (decision A, measured, local Ollama, 3 runs per version)
Goal "a shopping API with products and orders". The deterministic `planProblems` warnings count what's still wrong.

| Prompt version | Steps | Tables | Endpoints | `.sql` migrations | Warnings |
|---|---|---|---|---|---|
| Before Step 4 (Step 3 measurement, 2 runs) | 1, 1 | 0, 0 | 2, 2 | 0 (`.js`) | (no checks yet) |
| Step 4 v1: longer STEPS header + "-- no database" option still in the template | 7, **0**, **0** | 0, 0, 0 | 5, 2, 2 | 2, 2, 2 | 1, 2, 2 |
| v2: header back to "STEPS:", parser tolerant, the option removed from the template but still in a rule | 0, 8, 8 | 0, 0, 0 | 4, 4, 2 | 2, 2, 2 | 2, 1, 1 |
| **v3 (shipped): no "no database" wording anywhere** | **8, 8, 8** | **2, 2, 2** | **4, 4, 4** | **2, 2, 2** | **0, 0, 1** |

- v1's "0 steps" were a parser problem caused by my header change: the model wrote 4 good steps under "STEPS (4 numbered steps):". v2's "0 steps" (run 1) was the model leaving STEPS out entirely.
- The one v3 warning: "Steps 4, 5 don't say which files they create", which the deterministic check caught.
- These are 3 runs per version, not a benchmark. The checks stay as a safety net either way.

## Step 5 (2026-11-29): local usage per provider and the Today tab

| Layer | Result |
|---|---|
| Unit total | **345 tests: 344 pass, 0 fail, 1 skipped** = 336 + 9 in `usage.test.js` |
| Window: stop / teach / smoke / voice / cloud / code / build / audit / sandbox / layout | **14 / 19 / 11 / 26 (+1 timing line) / 17 / 28 / 22 / 13 / 10 / 15 ✔**, all exit 0 |
| **Window total** | **10 suites, 175 checks, all pass** in one pass (cloud 15 → 17: the Ollama line with reported and estimated tokens apart; nothing estimated on the Groq line when Groq reported) |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |

Notes:
- **One full baseline run;** focused test files during development (68/68 twice for the affected files). The code hash (now including `ai.js`) was the same before and after the window pass; the learner's fingerprint was unchanged.
- **Changed checks:** `cloud.test.js` reads `logs/provider-usage.json` and the `provider-usage` event (was `cloud-usage.json` and a `cloud-usage` event; the same numbers: 1 request, 160 reported tokens, 999 of 1,000 left). `reliability.test.js` reads the new file, and its health-check count now checks the increase (the start-up model-list check is counted too since Step 5).
- `logs/provider-usage.json` is Git-ignored (`.gitignore:12 mentor/logs/`).
- Screenshot looked at: `e2e-cloud-today.png` (the 💻 Ollama line above the ☁ Groq line, same style; reported and ≈ estimated tokens labeled apart).

## Step 6 (2026-11-29): release drills, 3 fixes, docs (the final M1 baseline)

| Layer | Result |
|---|---|
| Unit total | **353 tests: 352 pass, 0 fail, 1 skipped** (the real-PostgreSQL test, run separately below) = 345 + 7 drills in `m1-drills.test.js` + 1 in `router.test.js` |
| Window: stop / teach / smoke / voice / cloud / code / build / audit / sandbox / layout | **14 / 19 / 11 / 26 (+1 timing line) / 17 / 28 / 22 / 13 / 10 / 15 ✔**, all exit 0 |
| **Window total** | **10 suites, 175 checks, all pass** (unchanged from Step 5: no window suite runs with Ollama down) |
| Real VS Code | **8 ✔**, exit 0 |
| Real database | **8 tests: 8 pass**; the password never appeared in the raw output |

Notes:
- **Two full window passes, and only the second counts.** The first (also 175/175 and 8/8, on code hash `f6c8645c…`) ran before fix 3. Fix 3 came from looking at a screenshot afterwards, so the whole baseline (unit + windows + VS Code) was run again on the final code: hash `b8e26a32…`, the same before and after the window pass. The learner's window fingerprint (`0f8de15f…`) was unchanged after every run, including the 3 screenshot launches.
- **Mutation checks** (each restored, then the drills ran green again): fix 1 reverted → nothing-up fails at start ("Can't reach Ollama"); fix 2 reverted → it fails at the Commit coach; an unknown kind classified `general` → drill 3 fails (`cloud` instead of `local`); plain-words detection off → drill 6 fails ("typed password found in AI requests"); fix 3 reverted → drills 4 and nothing-up fail on the line text. `git diff` afterwards: `policy.js` and `privacy.js` unchanged.
- **Controls inside the drills,** so they can't pass vacuously: drill 3 asserts that no job failed, that at least 9 AI jobs finished and that the Commit coach got a message from the local model; drill 6 asserts that at least 3 placeholders and the question marker are in the requests, and that the undo copy and `teaching.json` really exist.
- **Screenshots looked at:** with nothing up, at 460 px and 380 px (the destination line "💻 No AI answer: Ollama isn't running (nothing sent)." on one line, 21 px tall; the Today line "· not running"; the warning-yellow ready text; no page errors); `e2e-cloud-destination.png` and `e2e-layout-380-proposal.png` (the normal texts and the Accept row unchanged).
- **Changed checks:** none. Fix 3 only changes texts in states no earlier test covered (normal runs get exactly the old texts, as the unchanged window suites show).
- **Measured for the docs** (plain-words detector, `scrubText`): caught "my password is …", "password: …", "api key: …"; not caught "it's … for the db", "the db uses …", "use … to log in".
