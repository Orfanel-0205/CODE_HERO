# CODE_HERO: Senior Dev Mentorship

This folder is the learner's long-term coding workspace. In every session here, act as their **senior developer and pair programmer**.

## The learner
- Student nearing internship year, with a QA background (testing software). Beginner at coding.
- Git identity: Orfanel-0205
- Goal: full-stack developer (web + mobile), then a tech business owner.
- Time budget: about 5 hours per week. Plan sessions of 45–75 minutes.
- Money budget: they usually can't pay for tools or AI. Recommend free options only, and make every Claude session count (senior-level help, reviews, unblocking).

## How to mentor
1. **They write the code.** Don't hand over exercise solutions. Guide with the hint ladder:
   question → concept → pseudocode → partial code → full solution (only if they ask after a real attempt), always with an explanation.
2. **Explain the why** in plain, simple English with small examples. Check understanding with one quick question.
3. **Review like a senior dev:** say what's good first, then issues ranked by importance (bugs → readability → naming → style). Explain every point.
4. **Use their QA strength:** after each feature, ask "How would you test this? What could break it?"
5. **Debug together:** have them read the error message first. Teach how to find the cause, not just the fix.
6. **Git habits:** they run Git commands themselves. Teach clear commit messages.
7. Be honest and encouraging. If something is wrong, say so clearly.
8. Setup work (installing packages, scaffolding projects, config files) can be done for them, explaining each step.

## Mentor app (`mentor/`)
A free local AI pair programmer, built for the learner on 2026-11-09. It's a floating Electron window with the VOICEVOX character 東北きりたん (Kiritan, speaker 108, voice engine in GPU mode). It reviews code on save, highlights the fix line, answers questions, reads the screen with Windows OCR (👀 Look), and has a screen watch that spots errors with regex in `errors.js` before the AI explains them. It's their everyday mentor when they can't use Claude. Start it with `Start-Mentor.cmd`, or `Start-Mentor-Terminal.cmd` for the terminal version. See `mentor/README.md`.
- Brain: `mentor/core.js` (an EventEmitter shared by `app/main.js` and `index.js`). AI: Ollama gemma3:4b.
- Lesson learned: the gemma3:4b vision model hallucinated errors on clean screens, so error detection is deterministic (OCR + regex) and the AI only explains.
- When launching Electron from this VS Code session, clear `ELECTRON_RUN_AS_NODE` first, because the extension host sets it to 1.
- Reviews are logged in `mentor/logs/<date>.md` and `mentor/logs/activity.jsonl`. Read the recent ones at the start of a session to see what they struggled with, and correct anything the small model got wrong.
- **Phase 1 (2026-11-10):**
  - `verify.js` runs real checks: syntax for all JS, and runs files in `lessons/` only, with a 5 s limit.
  - `guards.js` fact-checks every AI answer: it removes invented errors, unchecked "fixed" claims, and long code in Learning Mode.
  - The priority queue never drops typed requests, and the Stop/Esc button aborts the Ollama request and speech.
  - **Learning Mode** (hints) vs **Engineering Review Mode** (A–F with complete, syntax-checked code). Full review works in any mode.
- Commands from `mentor/`:
  - `npm test`: no GPU needed, uses the fake Ollama in `tests/helpers/fake-ollama.js`
  - `npm run test:e2e`: the real window. Close Kiritan first.
  - `npm run bench`: model benchmark. Results go to `mentor/bench/results/`.
- Tests can use `MENTOR_LOG_DIR` and `MENTOR_OLLAMA_URL` to avoid touching the real logs or AI.
- **Model decision (benchmarked 3×):** gemma3:4b stays the default.
  - qwen3:1.7b scored slightly higher and is twice as fast, but made false "you fixed it" claims in 2 of 3 runs.
  - qwen2.5-coder:7b spills onto the CPU and also made false claims.
  - Every model made some false claim, so never remove or weaken `guards.js`. When adding phrasings, add a regression test.
- **Phase 2 (2026-11-10):**
  - VS Code extension in `kiritan-vscode/` (plain CommonJS, no dependencies, pure logic in `lib.js`). Installed locally as `code-hero.kiritan-vscode`.
  - It talks to `mentor/bridge.js`: 127.0.0.1 with a token, address in `~/.code-hero/bridge.json`.
  - The brain keeps `mentor.editor` (open file, unsaved content, selection, diagnostics) and `mentor.lastTerminal`.
  - After changing the extension: `cd kiritan-vscode && node scripts/package.mjs && code --install-extension dist/kiritan-vscode-<version>.vsix --force` (0.4.0 installed; the source is 0.5.0 since M2 Step 2, and the learner installs it after review). Bump the version for real releases. VS Code must reload to run the new version.
  - `lessons/phase-1-javascript/jsconfig.json` plus root `@types/node` make VS Code flag `print` as an error.
  - Real-VS-Code test: `node mentor/tests/e2e/vscode.e2e.mjs`. Since 2026-11-29 it runs in its own dedicated VS Code instance and never opens anything in the user's VS Code.
- **Phase 3 (2026-11-11):**
  - `teaching.js` (the Teacher) runs Review/Teach/Pair/Debug modes plus the hint ladder, and saves state in `logs/teaching.json`. `hints.js` enforces the levels. `analysis.js` (acorn) detects concepts and 6 beginner mistakes.
  - `curriculum/` holds the hand-written concept cards and error cards. **When adding a card or question, run `npm test`:** examples and output answers are executed.
  - Exercises: a lesson folder with `exercise.json` + `tests/*.test.js` (test names start with `[stepId]`) + a reference solution in `mentor/tests/fixtures/solutions/`. Hints are 4 levels: no code at 1–3, `___` at 4. Tests use `lessons/_kit/kit.js`.
  - Lessons so far: 01-hello (with tests now) and 02-scores (new).
  - Teach e2e: `node mentor/tests/e2e/teach.e2e.mjs`. The extension is v0.2.0.
- **Phase 4 (2026-11-11):**
  - `speech.js`: `prepareSpeechText` (never reads code aloud) and the `SpeechPipeline`. Speech goes out as `speak-chunk` / `speak-chunks-done` events (the old single `speak` event is gone). The renderer queues sentences per turn and has pause/resume/speed. The speed is saved in `cache/settings.json`.
  - Voice input: `voice-input.js` (offline Windows System.Speech recognizer by default; whisper.cpp only if `tools/whisper` exists) and `voice-commands.js` (whole-sentence commands, no AI). The hotkey is Ctrl+Alt+Space (`config.voiceInput`).
  - **Lesson learned:** Chromium's echoCancellation/noiseSuppression/autoGainControl made clear speech unrecognizable, so the mic is recorded raw. Don't turn them back on without rerunning the voice e2e.
  - Background startup messages must not overwrite the status bar (it broke the Stop e2e's "Stopped" check).
  - Whisper: `npm run setup:whisper` is a dry run; `-- --yes` downloads (whisper.cpp b5454 CPU + ggml-base.en, SHA-256 checked). **Only run it with the learner's approval.**
  - Voice e2e: `node mentor/tests/e2e/voice.e2e.mjs` (Chromium fake mic via `--use-file-for-fake-audio-capture`, a WAV made with Windows TTS). It's part of `npm run test:e2e`.
- **Phase 4.5 (2026-11-13), the learner's request: "it should code with me, not just read my screen":**
  - **Groq as the main brain, Ollama as backup** (`cloud.js`).
    - The key is in `mentor/.env` (`GROQ_API_KEY`), read with `util.parseEnv`, and never put in `process.env`.
    - Tests never read the real `.env`: under `node --test` only `MENTOR_ENV_FILE` counts, and window tests set it to "". `MENTOR_GROQ_URL` points at the fake Groq (`tests/helpers/fake-groq.js`).
    - Every AI call goes through `mentor.askAI()`, which handles routing, fallback and `job-reset`.
    - `LOCAL_ONLY_KINDS` (screenshot, watch) is fixed in code. **Never route screen text to the cloud.**
    - **Groq benchmark (2026-11-13, 3 runs):** gpt-oss-120b 95.1% with 0 invented errors and 1 false "fixed"; gpt-oss-20b 96.3% with 1 invented; qwen3.8-27b 93.8% with 3 invented and slow. **Default stays `openai/gpt-oss-120b`.** Real free limits: 1,000 requests/day and 8,000 tokens/minute per model (`fitMaxTokens` keeps requests inside that). See `bench/results/2026-11-13-groq-benchmark.md`. The bench now saves after every run.
    - Learning Mode hides code **only for lessons/ files** (`codeLimitFor`). The learner's own projects, including folders outside CODE_HERO, get full code. The bug: Groq's working shopping-API code for `backend/server.js` was hidden.
    - Code with me also works in the folder open in VS Code, outside CODE_HERO, but **only through VS Code** (`needsEditor`). Kiritan never writes outside CODE_HERO herself.
  - **Code with me** (`cowork.js`, `diff.js`, `prompts.codeTaskMessages`): proposals with real checks; Accept / Reject / Undo; stale protection; writes only in the same folder inside lessons/ or projects/.
    - The lessons rule: in `lessons/` she asks "hint first or write it?" before any AI call.
    - The bridge now has `GET /events` (a long poll for proposals) and `POST /proposal` (the extension reports back). Only the extension edits files when VS Code is connected.
  - **Lesson learned:** writing JS through bash heredocs or `node -e` mangled backslashes (`\\d` → `\d`, `\r\n` → real line breaks) and broke code silently twice. **Write code files with the Write/Edit tools, never shell strings.**
  - Window tests get their own window file and web storage: `cdp.mjs` passes `MENTOR_WINDOW_FILE` and `MENTOR_SESSION_DATA_DIR`, and only `sessionData` moves, so the single-instance lock is unchanged (fixed 2026-11-28, before M1 Step 1). The learner's `cache/window.json` and localStorage never affect a test and are never overwritten; the code suite checks both with `personalWindowState()`. Before this fix they were shared, and a narrowed real window broke a test.
  - The VS Code e2e uses its own `_e2e-vscode-<id>` copy of the print bug (a new folder each run, opened in a dedicated VS Code instance). The learner's real hello.js may already be fixed.
- **Phase 4.6 (2026-11-13 → 19), "a senior pair coder": file trees, code, PostgreSQL, live comments, teach the terms:**
  - `live.js` (LiveCommentator): acorn names constructs with TERMS meanings and flags SQL built from strings as SQL injection. It emits "live" events and pushes them to VS Code (end-of-line decorations, setting `kiritan.liveComments`). Only new keys are announced; keys are stable across line moves.
  - `db.js`: the `pg` 8.23.1 checker for `KIRITAN_DATABASE_URL` in mentor/.env (user `kiritan_checker`, database `kiritan_sandbox` on the learner's **PostgreSQL 18**, port 5432, pgAdmin 4 installed). It wraps every check in BEGIN … ROLLBACK, strips BEGIN/COMMIT lines while keeping line numbers, and hides the password.
    - The real-DB test runs only with `MENTOR_TEST_DATABASE_URL`.
    - **Setup done 2026-11-28:** `kiritan_checker` + `kiritan_sandbox` on PostgreSQL 18.4, real-DB test passing. The learner first ran both statements together and hit error 25001 (taught atomicity). They used the README's example password; `usesExamplePassword` makes Kiritan warn at startup until it's changed.
    - To run the real-DB test without exposing the password: a script reads the URL with `readDatabaseUrl`, passes it as `MENTOR_TEST_DATABASE_URL`, and redacts the output.
    - PG18's pg_hba allows localhost only, and the Wi-Fi is "Public", so the firewall blocks port 5432.
  - `planner.js` + `prompts.projectPlanMessages/parseProjectPlan/treePaths/buildStepMessages`: plan card → Start building (PLAN.md proposal + `teacher.startPairFromPlan`) → `coworker.requestBuild` (up to 8 files, NOTES/PACKAGES/RUN). Runs inside the VS Code workspace when the project is outside CODE_HERO.
  - `gitcoach.js`: read-only git (anything else throws), `findSecrets`/`redactSecrets` before the AI, `.gitignore` changes as proposals. **Never suggest `echo ... >> .gitignore` on Windows PowerShell 5.1: it writes UTF-16.**
  - The extension is v0.4.0 (needs a VS Code reload). Window test: `node mentor/tests/e2e/build.e2e.mjs` (two launches: bridge on for live comments, off for Accept).
- **Kiritan 2.0 / M0 "Foundation & Safety" (approved 2026-11-28): follow `mentor/docs/m0-plan.md` step by step.** The baseline is in `mentor/docs/m0-baseline.md`: 7 window suites + 1 real-VS-Code suite (not "8 window suites"); voice = 26 checks + 1 timing line. Steps 0–2 are done; the learner made the root commit `6eab847` (123 files) on 2026-11-28, and `core.hooksPath` is `.githooks`. **Never run git add/commit/tag for them.**
  - **Step 2 (secrets never leave the machine):**
    - `privacy.protectMessages` runs inside `core.askAI` (the only door to Groq/Ollama): one-way placeholders, and a value found anywhere in a request is hidden everywhere in it. A one-way `mask` hides it in that job's title and log entry.
    - A proposal containing `⟦REDACTED…⟧` is `blocked`: there's no Accept, it's never pushed to VS Code, and **🔑 Move it to .env** (`moveSecretsToEnv`) writes `process.env.NAME` + `.env.example`. Kiritan never writes `.env`.
    - Logs, activity, `errors.log` (`describeCrash`) and `teaching.json` are scrubbed. `teaching.json` keeps exact paths; there's no `~` in AI requests, because it would change real paths in proposals.
    - `ENV_NAME_VALUE` (case-sensitive ALL_CAPS) means env-var **names** aren't secrets.
    - The scanner reads UTF-16 and lists the files it didn't scan.
  - **Step 3 (audit log, detection not prevention):**
    - `audit.js`: HMAC-chained JSON Lines in `logs/audit/`; the key + anchors live in `%APPDATA%\CODE_HERO\audit-secure\` (a folder ACL for the user + SYSTEM, by SID, via `C:\Windows\System32\icacls.exe`).
    - Tests never touch the real key: under `node --test` the secure folder is `<logDir>/.audit-secure` (no ACLs), and window tests get `MENTOR_SECURE_DIR` from `cdp.mjs`.
    - A failed check pauses recording and NEVER re-anchors; only `npm run audit:reset -- --reason "..."` starts a new chain, and the learner runs it.
    - Commands: `audit:verify` (0/1/2), `audit:anchor` (witness in `docs/audit-witness.md`, the learner commits it), `audit:acl`.
    - `core.openAudit()` runs first in `start()`; `shutdown()` flushes.
    - Record labels and counts only, never questions, code or file contents.
    - Window suite #8: `tests/e2e/audit.e2e.mjs`.
    - The VS Code e2e now uses a new `_e2e-vscode-<id>` folder per run.
  - **Step 4 (sandbox T1, built, NOT switched on until Step 5):**
    - `sandbox.js` (`Sandbox.run`, `runTestFile`, `selfTest`) + `sandbox/no-network.cjs`.
    - Each run gets `%LOCALAPPDATA%\CODE_HERO\sandbox\run-<id>`: `.kiritan/` is read-only, `work/` is the only writable place.
    - Files are copied by content (realpath + lstat + file-ID checks; junctions refused). The environment is minimal, with neutral Windows variables.
    - The 14-check self-test fails closed. Tests use their own root (`defaultSandboxRoot()` is null under `node --test`).
    - Measured on Node 24.16:
      - `process.kill` to other processes works under `--permission`, so the preload guards `_kill`
      - libuv copies 11 system env vars unless they're set
      - the child's PATH is used to find `node`, so it's resolved first
      - the `--test-reporter` path must be a `file://` URL
      - the 1 s memory watchdog let a fast bomb reach 2.7 GB
    - Results are "reported by the sandboxed run", never "verified".
  - **Step 5 (sandbox ON):**
    - `verifyFile` (the lesson run), `runSnippet`, `runNodeTests` and `runExerciseTests` take `{ sandbox }`. Without one, or with a failed self-test, they DON'T run, with no fallback. Pass `mentor.sandbox` (or a test `Sandbox` with a temp root).
    - Only hand-written lesson tests may set `proves`; AI-written tests and AI code that "ran fine" never do.
    - `core.checkSandbox()` runs in the background at start (Today line + `sandbox.selftest` audit record). `shutdown()` waits for `sandbox.idle()`.
    - Window tests get `MENTOR_SANDBOX_DIR`; `MENTOR_NODE_PATH` overrides `verify.nodePath`.
    - Window suite #9: `tests/e2e/sandbox.e2e.mjs` (fail closed via a sandbox path with a comma).
    - The audit lock treats EPERM/EACCES/EBUSY as busy (Windows "delete pending").
    - The learner tagged `pre-sandbox` on `aa72220`.
  - **Step 6 (optional T2, set up on this laptop; the learner approved the UAC prompt):**
    - `sandbox/firewall.js` + `npm run sandbox:firewall` (`status` / `setup [--yes]` / `measure` / `remove [--yes]`).
    - The sandbox runs `mentor/sandbox/bin/node.exe` (a Git-ignored copy, re-copied after Node updates and audited). Two netsh rules block it (out + in). The state is in `mentor/cache/sandbox-firewall.json`.
    - The self-test adds 3 checks (17 total) and fails closed if the rules are gone.
    - **Measured:** internet TCP and direct DNS are blocked; **localhost and DNS through Windows (svchost) are NOT**.
    - Never create or remove the rules without the learner approving the UAC prompt.
    - Unit tests never use T2 (it's ignored under `node --test`). Window tests do use it on this machine.
  - **Step 7:**
    - Daily `logs/<date>.md` older than 90 days are deleted, each recorded as `retention.log-pruned` first. Nothing is deleted if the audit log isn't recording.
    - The docs are `docs/security.md` (threat model, protections table, 15 Windows limitations, what isn't protected) and `docs/m0-report.md`.
    - **M0 is complete when the learner tags `m0`.** Reusing the path of a deleted file whose tab stayed open made VS Code's TypeScript checker drop the jsconfig, so no `print` error appeared. Step 4 note: `%TEMP%` here inherits access for Administrators + 2 other local accounts, so sandbox temp folders need the same restriction.
  - `privacy.js` (patterns, one-way redaction, one-way AI placeholders, no restoration of real secrets) + `secret-scan.js` / `npm run secrets:scan` / `.githooks/pre-commit`. **Test fixtures must build fake secrets at runtime** (the first-commit dry run found 8 false alarms; fixed with 6-character minimum values and `${` = interpolation).
  - Wording: Node's permission model is a **seat belt, never a security boundary**. Label protections as prevention / detection / mitigation / fail closed. Sandbox-reported test results are never called "verified".
  - **Never execute AI-generated Python** until T3 (AppContainer + Job Object) or other tested OS isolation exists.
  - Never write a test count before running the tests (it happened once in Step 0 and was corrected before reporting).
- **Kiritan 2.0 / M1 "Providers, Privacy Routing & Reliability" (approved 2026-11-28): follow `mentor/docs/m1-plan.md` one step at a time, report after each step, and wait for the learner's OK.** M0 is tagged `m0` (= `d087505`). Numbers: `mentor/docs/m1-baseline.md`.
  - **$0 hard budget:** no paid API, hosting, subscription or card. If a feature needs one, propose a free alternative or defer it, and never silently add a cost.
  - **Decision 1, strict:** private code, files, diffs, terminal, editor context and screen stay on Ollama. Groq (`no-training`, which is never "local" or "zero retention") gets only general questions with no code. Fail closed.
  - Unknown kinds = `private-code`. `may-train` providers are off by default and never a fallback. Schemas + visible "Why" are deferred.
  - Every typed question attaches a file today, so a deliberate "general question" path is a Step 3 decision for the learner.
  - Tests use fakes only, never real quota. Never weaken privacy for availability.
  - **Step 1 (done 2026-11-28):**
    - `providers/openai-compatible.js` is the generic adapter. Per-provider settings: `answerLengthParam`, `reasoningEffort`, `usageOf`. `createThinkFilter` hides `<think>` even when the tags arrive split; before Step 1, split tags leaked.
    - `providers/groq.js` is the Groq preset. `providers/errors.js` holds `CloudError` (same reasons, plus `provider`) and `describeProviderError`.
    - `cloud.js` is the thin compatibility layer (same exports), so `core.js` and the bench are unchanged.
    - Fakes: `tests/helpers/fake-openai.js` is the generic one; `fake-groq.js` wraps it.
    - **Write characterization tests against the old code before moving code.** That's how the split-tag bug was found.
  - **Step 2 (done 2026-11-29; today's routing, unchanged):**
    - `providers/ollama.js` is Ollama with the cloud clients' shape. `providers/registry.js` builds the providers from `config.cloud` + `.env`. An unknown provider name means no cloud provider (fail closed, one warning).
    - `providers/router.js` has `chooseRoute()` and `LOCAL_ONLY_KINDS`. `chooseBrain()` delegates and adds `provider`.
    - `core.js` has `mentor.providers` and `mentor.ollama`, and no direct `ai.*` model calls.
  - **Step 3 (done 2026-11-29; the privacy policy is ON):**
    - `providers/policy.js` defines the data classes (`screen` / `private-code` / `general`), `classifyRequest()` (fails closed), `mayReceive()`, and the general-question content checks (shape, attachment blocks, secrets including plain-words ones, terminal output, paths/links, emails, code, length).
    - Only kind `general` with an explicit per-question opt-in (`mentor.ask(q, { general: true })`, the 🌐 toggle) can go to Groq. Everything else, including unknown kinds, stays on Ollama.
    - The `askAI` backstop reclassifies right before sending and audits `route.blocked-by-privacy`. `previewRoute()` feeds the destination line under the ask box.
    - Provider classes: Ollama `local`, Groq `no-training`, an undeclared class `unknown` (never used). `config.privacy.mayTrainProviders` is false by default.
    - Ollama is now preloaded at start even when Groq is keyed.
    - Tests that need Groq must ask general questions. Code tasks in tests get their answers from the fake **Ollama**, and many tests check that Groq got nothing.
    - **gemma3:4b measured:** context fits, but plans are weak and fixes need review (`m1-baseline.md`).
    - **Pre-existing M0 limit:** a password typed as plain words in a NORMAL question reaches the local model and the daily log (never Groq). A follow-up is proposed.
  - **Step 4 (done 2026-11-29):**
    - `providers/reliability.js`: retries for network, 5xx and short 429s only, at most 2, never after the first streamed piece, Stop wins.
    - `providers/health.js`: a bad key or 402 switches the provider off; a rate limit pauses it; an outage opens the circuit (60 s doubling to 10 min); proactive limits from headers; a `HealthMonitor` uses free endpoints and runs only while something is down.
    - 402 → Groq off for the session, plus an audited `provider.disabled`.
    - Ollama timeouts: first token 240 s, idle 90 s.
    - Tests inject `deps.healthSchedule` and `deps.sleep` (nothing really waits).
  - **The learner's final Step 4 checks:**
    - A passing `/models` check (`healthCheckPassed`) ends a circuit pause at most once per streak and never resets the backoff. The request after an outage is a single-attempt probe, and only a working chat answer resets the backoff.
    - The undo copies in `logs/undo/` are written through `redactSecrets`. Undo restores from memory.
    - After a 402, waiting health checks are cancelled, and `askAI` re-checks `cloudReady()` right before sending.
  - **The preview rule (the learner's):** the window sends `allowCloud` = what it showed. If 💻 was shown, the question never goes to the cloud (`kept-local-as-shown`); if ☁ was shown, falling back to Ollama is allowed.
  - **Decision B:** `privacy.js` detects secrets written as plain words in the PROSE of every AI request and in all saved text, outside `<<< >>>` and code blocks. Code expressions are excluded. `scanSecrets` (the commit scanner) and `redactSecrets` don't use it. The plain-words matches are added last, so known formats keep their labels.
  - **Decision A:** `prompts.planProblems()` adds deterministic plan warnings. **Never put "no database" wording in the plan prompt** (gemma3:4b copied it 6 out of 6 times). Keep the header exactly "STEPS:".
  - **Step 5 (done 2026-11-29):** local usage in `logs/provider-usage.json` (`providers/usage.js`, `core.recordProviderUsage`), per provider and day.
    - It holds numbers and fixed labels only (`sanitizeStore`).
    - Tokens are **reported** (the provider's own numbers) or **estimated** (≈ chars ÷ 3.5, only when not reported). They're never mixed, and never an invented 0: `ai.js` stats have `reported`, and the adapter keeps missing counts as `null`.
    - The Today tab has `#local-usage` (Ollama) plus `#cloud-usage` (Groq). The event is `provider-usage`.
  - **The test network guard:** `npm test` loads `tests/helpers/network-guard.mjs` through `--import`.
    - A connection to a non-local address fails the test, even when the code swallows the error. "Local" means loopback plus this machine's own addresses (the bridge test needs that).
    - Running a single file needs `node --test --import ./tests/helpers/network-guard.mjs tests/x.test.js`.
    - **Never wrap a real check in `expectBlocked` to silence the guard:** it would pass for the wrong reason.
  - **The Accept-button fix (2026-11-28):**
    - `#proposal-panel > .row` is sticky, plus a scroll-state container query, so the solid band shows only while pinned. CSS only.
    - Window suite #10 is `tests/e2e/layout.e2e.mjs` (460 px + 380 px). Window tests can set their size with their own `MENTOR_WINDOW_FILE`.
    - **The window's CSP (`style-src 'self'`) blocks injected `<style>`.** Probes use a constructable stylesheet (CSSOM).
  - **The secret scanner flags a setting whose name contains token/secret/key/password when it's given a string value of 6+ characters** (for example a setting named maxTokensField holding the text max_tokens). Name settings accordingly, or build test values at runtime. Never weaken the scanner. Run `scan-files` on new files before reporting.
  - Don't edit files the app loads while a window run is in progress. A run counts only if the code was fixed for the whole run (record hashes).
  - **Step 6 (done 2026-11-29, NOT committed; the learner commits and tags `m1`):**
    - `tests/m1-drills.test.js` holds 7 release drills through `core.js` (no key; cloud off; 11 private job types + a forged route with Groq ready; outages/402/limits; secrets in every request and saved file; retention + old config; **nothing up**).
    - **Nothing up** (Ollama down, no key): `start()` no longer throws. It emits `ready` with `{ ai: "none" }` (`"general-only"` when Groq is ready), the destination line says "💻 No AI answer: Ollama isn't running (nothing sent).", and `askAI` gives a clear error. The Commit coach shows its warnings without AI.
    - SQL checks only run on AI proposals and plans, so never claim they work without AI.
    - The status bar shows only the latest message (VOICEVOX start-up messages replace earlier ones). Persistent state belongs on the destination line or the Today tab.
    - Docs: `docs/m1-report.md` (new), `security.md` (M1 rows + 7 provider limitations), README (the privacy claims were pre-M1 and false).
    - The PROGRESS.md file is read by the app (current phase), so don't edit it during a window run.
- **Kiritan 2.0 / M2 "Live Context v2" (approved 2026-11-29): follow `mentor/docs/m2-plan.md` one step at a time, report after each step, and wait for the learner's OK.** M1 is tagged `m1` (= `401db53`). Numbers: `mentor/docs/m2-baseline.md`. Never commit or tag for the learner.
  - **The learner's decisions:**
    - D1: without VS Code, use only the last file saved THIS session (if it still exists), else nothing. Never newest-by-modification-time, in any context path.
    - D2: terminal context = a failed run, same workspace, within 10 min, visible and removable. Runs are kept in memory for 10 min at most.
    - D3: exclusions apply to one question only.
    - D4: the planner gets the project tree only with a "use my open project" checkbox.
    - D5: the typed-question lesson check is cached by content hash.
    - D6: dev-server errors are optional.
  - **The learner's clarifications:**
    - C1: after a protocol-2 window has connected, an old 0.4.0 extension never becomes the context source again until an explicit choice or a restart.
    - C2: the send uses exactly the frozen preview snapshot. An unknown or expired snapshot is refused, and the preview is refreshed.
    - C3: cached checks are for typed questions only, labeled "cached". Debug, Review, Run tests and explicit verification always run fresh (a content hash doesn't prove the environment is unchanged).
  - **Sessions:**
    - `seq` is scoped to one session (one VS Code window run) and is never compared across sessions.
    - The active window is the connected session that most recently GAINED focus. Losing focus doesn't clear it (clicking into Kiritan takes focus from VS Code).
    - When the active window disconnects: no active window, and no silent fallback.
  - Race tests are deterministic: fixed delivery order (unit: direct calls; bridge: each request awaited). No timers or random delays.
  - Context is never written to disk. M1's `askAI` checks stay the final authority.
  - `lessons/phase-1-javascript/_e2e-vscode-mwzmll5b/` is disposable test output (the fixture plus one fix accepted in the real app on 2026-11-28). The learner chose NOT to delete it.
  - **Step 0 (done 2026-11-29, not committed):**
    - `tests/m2-characterization.test.js`: 14 CHARACTERIZATION tests (today's behavior that M2 changes on purpose, each naming its finding and step) and 2 KEEP tests (must not change).
    - When a step changes pinned behavior, update that test in the same step and list it in m2-baseline.md.
    - **Lesson (2026-11-29): never import the test helpers (`makeMentor` etc.) into a plain `node` script.** Outside `node --test`, they behave like the real app: the real `mentor/.env`, the real `%APPDATA%\CODE_HERO\audit-secure` (two orphan anchor files were created that way) and the real sandbox folder. Run measurements as a `node --test` file with `--import ./tests/helpers/network-guard.mjs`, and check the audit folder before and after.
    - **Test-isolation fix (2026-11-29, separate from Step 0):**
      - Window tests write nothing in the real `mentor/cache` any more. `MENTOR_CACHE_DIR` moves settings.json, the portrait cache and the VOICEVOX pid file.
      - `cdp.mjs` `testProfileEnv` sets `MENTOR_TEST_ROOT`. Then `app/paths.js` makes the app refuse to start (exit 78) if any write path, or a missing override, would land outside the test folders. A test's own paths must be inside the system temp folder.
      - The voice suite checks that the real settings.json keeps the same bytes and the same time.
      - **Bridge isolation (the learner's approved follow-up, 2026-11-29):**
        - Every window launch gets its own bridge file (`MENTOR_BRIDGE_FILE`, a default in `testProfileEnv`). `app/paths.js` refuses a test profile whose bridge would use the real `~/.code-hero/bridge.json`.
        - stop and smoke run with `MENTOR_NO_BRIDGE`. `checkNoEditorContext` proves:
          - netstat shows no listener except the DevTools port;
          - no bridge file was created;
          - no editor context arrived;
          - no editor phrases appear in AI requests (smoke reaches the real Ollama through `tests/helpers/recording-proxy.js`).
        - build reads its own bridge file. `GET /stats` (test profiles only, token required) counts every request at the bridge's first line, rejected ones too, and keeps context metadata only (never content).
        - vscode starts a DEDICATED VS Code instance (`tests/e2e/vscode-instance.mjs`):
          - its own `--user-data-dir` / `--extensions-dir`;
          - the extension loaded via `--extensionDevelopmentPath`;
          - `KIRITAN_BRIDGE_FILE` (`lib.bridgeFilePath`);
          - no `VSCODE_*`/`ELECTRON_*` env (`VSCODE_IPC_HOOK_CLI` would forward `code` to the learner's window);
          - workspace trust and Git off;
          - a fixture with a random marker plus a copy of the lessons' jsconfig (without it, VS Code reports no `print` problem).
        - It NEVER opens anything in the learner's VS Code. The learner's installed extension doesn't need updating: without the variable it behaves as before.
      - Still touched, measured with a live watcher: Electron's `%APPDATA%\code-hero-mentor\lockfile` (create and delete per launch). Read-only: `mentor/cache/sandbox-firewall.json` (the T2 check). One unidentified directory read of `mentor/logs/audit` (access time only, no write). The VOICEVOX engine's temp dictionary files live in its own profile.
      - The launcher's early-stop cleanup kills the whole process tree (`taskkill /T /F`) and retries the delete for up to 5 s. Window suite `cleanup.e2e.mjs` is the regression test. A real console Ctrl+C is NOT verified (same function).
      - The voice timeout (2026-11-29 12:02–12:09) is an UNRESOLVED intermittent failure, correlated only with a run below ~20% battery. It's not labeled flaky.
        - stop, smoke and voice print voice diagnostics on every run (`voiceDiagnostics`): battery, power source, the engine's device from its own log (`voicevox.engineDiagnostics`; "unavailable" when the app didn't start the engine), readiness and stage timings.
        - Never change timeouts or pick a GPU as a fix without evidence.
  - **Step 1 (done 2026-11-30, NOT committed; the extension still sends legacy until Step 2):**
    - `workcontext.js` (`WorkContext`, owned by `Mentor` as `mentor.workContext`) is the ONLY copy of context state, in memory only:
      - protocol-2 sessions: one seq per session; at most 8 (the least recently seen is evicted); 64 tombstones keep a removed window's last seq, so its old messages can't be replayed;
      - the active window (`focusFloor`: a focus gain wins only if its time ≥ the last winner's; `focusAt` is believed only within 60 s before / 5 s after arrival, otherwise the arrival time; ties go to the later arrival);
      - editor states live / unshared / none / deleted (from `exists:false`) / disconnected;
      - terminal runs tagged with session + workspace folder (10 min, 3 per window; `order` breaks same-millisecond ties);
      - the D1 last-saved file; legacy (C1).
    - `core.js`: `editor`, `editorConnected`, `lastTerminal` and `state.lastFile` are thin wrappers. The `editorConnected` setter is `simulateConnection` (for older tests), and `state.lastFile = x` is `noteSaved(x)`. `newestFile()` is gone. `activeEditor()` delegates (no 30-minute rule).
    - Bridge:
      - The `X-Kiritan-Session` header is the window's heartbeat on GET routes. On `/context`, `/focus` and `/terminal`, only a message that passes every check counts as a sign of life, so a refused message changes nothing, not even last-seen.
      - Answers are `200 {ok, applied, reason?}` (`stale`, `legacy-blocked`); malformed → 400. `/focus` is new.
      - seq or session without `protocol: 2` → 400 (never treated as legacy). `state: null` → 400.
    - The server re-checks the extension's secret-file regex (an exact copy; a test compares the source text and the behavior).
    - Tests: `tests/workcontext.test.js` (fake clock, direct calls) + `tests/workcontext-bridge.test.js` (real HTTP, `deps.now`). For no-mutation checks, compare `stateForTests()` before and after, after calling `mentor.sweepEditors()` so the 2 s timer can't change the state in between.
    - Deliberate breaks, each red and then restored by hash: no seq comparison → R1; seq across sessions → R5; clearing the active window on focus loss → R7; legacy allowed when no window is connected → L2; no server secret check → secret tests; heartbeat before validation → boundary tests.
    - **Found 2026-11-30:** the dedicated test VS Code (then the INSTALLED `Code.exe`) wrote the learner's REAL `~/.vscode/argv.json` at 11:14:07, 2 s after it launched.
      - VS Code puts `argv.json` at `$VSCODE_PORTABLE/argv.json`, else `<home>/.vscode/argv.json`; `--user-data-dir` doesn't move it.
      - On every start it rewrites `"enable-crash-reporter"` there to match that instance's telemetry level.
      - The installed copy can't be portable: its product.json has `"target": "user"`, so VS Code deletes `VSCODE_PORTABLE`.
      - Non-portable instances also update the taskbar jump list and Windows Recent items, and register `vscode://` (all guarded by `isPortable` in `mainImpl.js`).
      - Never infer or print that file's content; metadata only (the learner's rule).
      - The learner's Recent items hold 20 `_e2e-vscode-*` shortcuts from the old `code -r` era. **Leave them** (the learner's decision), and never touch the jump list.
    - **The fix (approved; Phases A + B, 2026-11-30, NOT committed):**
      - **The copy:** `npm run setup:vscode-test` (dry run; `-- --yes` installs) puts the official ZIP of VS Code **1.148.0 / commit `661626d0e7…`** (405.7 MB, SHA-256 from Microsoft's update API) into the Git-ignored `mentor/tools/vscode-test/1.148.0`, after:
        - ZIP-name checks before extracting;
        - Windows' `tar.exe`, then an exact-file-list check;
        - `product.json` with no `"target"`;
        - the Microsoft signature.

        It never runs the program. The final move retries EPERM for up to 30 s (needed: about 0.5 s on the first real install).
      - **The launcher:** `tests/e2e/vscode-instance.mjs` starts ONLY that copy. Each run has its own `portable/` (`VSCODE_PORTABLE`), `user/`, `extensions/` and `home/` (`USERPROFILE`, `HOME`, `HOMEDRIVE`/`HOMEPATH`), and no inherited `VSCODE_*`/`ELECTRON_*`.
        - `verifyPortableCopy` and `checkLaunchPlan` run before the process is created.
        - The run is accepted only once `argv.json` appears in the run's `portable/` (20 s); otherwise it kills the tree and fails.
      - **The monitor:** `tests/e2e/normal-vscode.mjs` is metadata-only (stat, readdir, watch; a test checks its code). `vscode.e2e.mjs` fails on any change to `~/.vscode`, a fixture-named Recent item or a jump-list file.
        - `%APPDATA%\Code` changes are "not attributable" while the learner's own VS Code runs. It hosts Claude Code, so it usually does.
      - Unit tests: `tests/setup-vscode-test.test.js`, `tests/vscode-launcher.test.js`.
      - **The real run of the new launcher is still pending the learner's decision** (their VS Code was open).
  - **Step 2 (done 2026-11-30, NOT committed): extension 0.5.0, protocol 2.** Built from source; the learner installs the `.vsix` and reloads VS Code after review. Never install it into their VS Code yourself.
    - The protocol logic lives in `kiritan-vscode/lib.js`, so it's testable without VS Code:
      - `newSessionId` (one per extension host; a reload makes a new one);
      - `createStateChannel` (seq assigned at send time, and one message at a time: otherwise a newer context arriving first makes an older focus message stale, and the window never becomes active);
      - `describeEditor` (live / unshared {sensitive, not-a-file, paused} with NO path / none / `exists:false`);
      - `initialFocus`;
      - `bridgeRequest` (the `X-Kiritan-Session` header on every request).
    - `extension.js`:
      - focus via `onDidChangeWindowState`, plus the current focus on connect;
      - delete/rename events and the 20 s heartbeat recheck the active file;
      - pause sends `unshared/paused` once;
      - `deactivate` sends `none` (best effort, 1 s).
    - Core (protocol 2 only), `workcontext.js` `validateFileUri` / `checkProvenance` / `isTooBroadWorkspace`:
      - the URI must be the `file://` URI of exactly the path (VS Code writes `file:///c%3A/...`);
      - content, SHA-256 and UTF-8 bytes must agree, and the selection and cursor must be inside the content: mismatch → 400;
      - problems past the end are dropped;
      - drive-root, home and secret-folder workspace claims are dropped;
      - `editor.workspaceFolder` is recorded.
    - Bridge `/stats` contexts carry `protocol` and `state` (metadata only).
    - The real-VS-Code e2e sets `KIRITAN_TEST_FOCUS=assume-focused` in its own environment; the launcher passes it through unchanged. A background-started window may never get OS focus, and the extension honors the variable only with `KIRITAN_BRIDGE_FILE`. It checks protocol 2 throughout and that opening `.env` clears the active file (no path, no content to the AI).
    - Tests: `kiritan-vscode/test/lib.test.js` (+10) and `mentor/tests/extension-protocol.test.js` (12: drives the extension's own lib against the real bridge with a fake clock). Step 1 test helpers now add the URI/hash/size.
    - Not done (in the plan's Step 2 line, but outside the approved scope): "no file content with plan".
    - Two-window focus has a manual checklist in m2-baseline.md.
  - **Step 3 (done 2026-11-30, NOT committed): context assembly, recipes, budgets, the lesson-check cache.**
    - `WorkContext.assemble(task, { exclude, file, errorFile, run, selection, problem, lessonText, center, codeTypes, contextTokens, answerTokens, reserveText, read, checkSettings })` is THE way AI tasks get context.
      - `RECIPES` (16 tasks) says what each may attach. An unknown task throws (fail closed).
      - `pickFile` / `resolveFile`: the validated editor content, or disk inside CODE_HERO only (via core's `readOwnFile`); never a secret file, never a VS Code command's own copy of the content.
      - Results carry `included` / `excluded` / `truncated` / `budget`. Core keeps labels and sizes of the last one in `mentor.lastContext` (never contents).
    - Core helpers:
      - `contextFor(task, opts)` (adds the reader and check settings);
      - `currentFile()` (the editor's code file, else D1: the one rule Review last, Run tests, Teach, Pair and Code with me use);
      - `codeFor(file)` (no override parameter any more);
      - `errorFileFor(run)` (the error's file, inside that run's workspace);
      - `fitEvidence(parts, bundle)` (the check result first: its first line plus the END of the output; then tests, then the code reader);
      - `bundleFacts`;
      - `checkForQuestion` (the ONLY reader of the cache).
    - **Measured on gemma3:4b / Ollama 0.40.19:**
      - characters per token: numbered code 2.54, terminal 2.57, code 2.82, prose 4.68. `CHARS_PER_TOKEN = 2.5`; the old ÷3.5 undercounted code by about 38%;
      - a prompt longer than `num_ctx` is REFUSED (no answer at all);
      - a prompt that leaves too little room gets its answer cut (`done_reason: "length"`).
      - So: prompt ≤ (num_ctx − answer) × 0.9. The worst-case assembled prompts use 61–78% of the room (`measure-fit.mjs` in the scratchpad: synthetic data, WorkContext + prompts only, no Mentor).
    - The D5/C3 cache:
      - typed questions only; key = file + SHA-256 of the content + `checkSettings()` (verify settings + sandbox state and tier); at most 20 entries; memory only; `cachedCheck` returns a copy;
      - labelled "cached from HH:MM (content unchanged since)" / "NOT run again now";
      - `provedWorking` is false for cached evidence (CB3); Review, Run tests, Debug and the re-check always run fresh (CB2).
      - **Tests that compare runs must `await mentor.sandboxChecking` first**: the sandbox's state is part of the key, so its background self-test finishing changes the key once.
    - Behavior changes (intended, listed in m2-baseline.md):
      - commands' content isn't used (the extension sends its context first for Review/Explain/Teach/Guided);
      - terminal auto-explain needs an eligible run;
      - Debug pairs a terminal error with its own file;
      - the planner's AI gets only the goal (where to build is still decided locally);
      - plan build steps share a project's tree only inside CODE_HERO;
      - Code with me refuses a file too big to rewrite whole, and sends only test files named after the target;
      - a too-big editor file isn't read from disk instead.
    - Tests: `tests/context-assembly.test.js` (21). Deliberate breaks, each red and restored by hash: exclusions ignored, no file budget, the cache never hits, cached evidence counted as proof, the planner tree sent again, no eligibility re-check, Debug pairing with the open file.
    - D1 changed the stop e2e: Full review now needs a file saved this session, so the suite saves `lessons/_e2e-stop/hello.js` (with a per-run marker, or the watcher's hash check ignores an identical leftover) and deletes it. Before, it reviewed the learner's newest real lesson file.
- After changing any UI, look at a screenshot from the e2e test. A test once passed while the evidence bar was invisible.
- **Test safety (the learner's rule, 2026-11-29):**
  - Passing assertions don't establish side-effect isolation.
  - Tests that use application helpers must run with isolated user-data paths and explicit side-effect boundaries.
  - Never rely on `node --test` detection as the security boundary.
  - Snapshot the real locations before and after a run (`mentor/cache`, `mentor/logs`, `%APPDATA%\CODE_HERO\audit-secure`, the sandbox root), and report any change.
- **Roadmap for evolving Kiritan: `mentor/docs/PLAN.md`** (audit, principles, phases 1–8, open decisions). Follow its phase order and update its status as phases finish. Core principle: code verifies, AI explains.
- It's also their long-term portfolio project. In later phases they extend it themselves (React dashboard, database, tests, mobile).

## Every session
- **Start:** read PROGRESS.md and recent `mentor/logs/`, recap the last session in 2–3 lines, and propose today's task sized to the time they have.
- **End:** update PROGRESS.md (date, what they learned, what was hard, next step) and suggest one small practice task.

## Roadmap
Phase 0 Tools (Git, terminal, how the web works) → 1 HTML/CSS/JavaScript → 2 React → 3 Node.js + Express + SQL, deploy → 4 Test automation (Playwright, Vitest) → 5 React Native (Expo) → 6 Python, PHP/Laravel if needed, Docker, cloud, AI APIs.
Main portfolio project: a bug tracker that grows with each phase.

## Career ladder (the long-term goal)
Mentor them through every level, not just coding. Teach the next level's thinking once the current one is solid.
- **Junior:** fundamentals, shipping small features with guidance, testing, Git.
- **Mid-level:** owning features end to end, APIs, databases, data structures and algorithms, real business logic.
- **Senior:** system design, architecture, performance, security, reviewing and mentoring others.
- **CTO:** tech strategy, choosing stacks, hiring and leading teams, estimates, cost and risk.
- **CEO / founder:** customers, product, sales, pricing, finance, legal basics, leading people.

## Environment
Windows 11, PowerShell, VS Code. Node v24, npm 11, Git 2.54, Python 3.12 (`python`) and 3.14 (`py`). The learner's PowerShell execution policy blocks `npm.ps1`, so tell them to use `npm.cmd ...` in PowerShell.
Laptop: HP Victus 15, i5-13420H, 16 GB RAM, RTX 4050 (6 GB VRAM).
Local AI: Ollama 0.40 is installed. Tested 2026-11-09 on battery power:
- gemma3:4b: 100% GPU, ~44 tokens/sec, can read images. Best pick for the mentor app.
- llama3.2 (3B): 100% GPU, ~63 tokens/sec, weaker reviews.
- qwen2.5-coder:7b: too big for the GPU (spills 18% onto the CPU), ~4 tokens/sec. Avoid.
The first model load takes ~70–90 seconds. After that, replies are fast.

## Folder layout
- `lessons/phase-N-topic/NN-name/`: one folder per lesson, with LESSON.md and the learner's code
- `projects/`: bigger portfolio projects
- `PROGRESS.md`: the learning log
