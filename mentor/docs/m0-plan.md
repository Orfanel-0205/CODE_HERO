# M0 "Foundation & Safety": Approved Plan and Implementation Checklist

**Status:** design v2 approved 2026-11-28 with adjustments A–D. **All steps done** (Step 1 by the learner; Step 6's UAC prompt approved by the learner). M0 is complete when the learner tags `m0`. Report: [m0-report.md](m0-report.md); security overview: [security.md](security.md).
**Rule for every step:** inspect → change the smallest safe thing → run the baseline commands (`docs/m0-baseline.md`) → report exact results → the learner commits.

## Words used precisely in this plan (and in all M0 docs)

| Word | Meaning | Example in M0 |
|---|---|---|
| **Prevention** | Stops the bad thing from happening | The sandbox blocks writing outside its folder |
| **Detection** | Notices that it happened (or almost happened) | The audit chain shows an edited log line; the scanner reports a staged key |
| **Mitigation** | Makes the damage smaller when prevention fails | Minimal environment: even if code escapes the network block, it can't read your keys |
| **Fail closed** | If a protection can't be set up, the risky action doesn't happen at all | Sandbox self-test fails → no code runs, the label says why |

**Never write** "secure sandbox" or "isolated". Node's permission model is a **seat belt** (Node's own word): it stops accidents by trusted code, and malicious code can bypass it. Only an OS-level mechanism (T3) is a security boundary.

## Step checklist

### Step 0: Foundation, before Git ✅ (2026-11-28)
- [x] Measure the exact baseline (`docs/m0-baseline.md`), including smoke with Ollama running
- [x] `.gitignore`: `.env.*` (keep `.env.example`), screenshots, `*.log` (keep the benchmark log), e2e leftovers, `mentor/sandbox/bin/`, Windows clutter
- [x] `.gitattributes`: LF for the hook, CRLF for `.cmd`, binaries marked binary
- [x] `privacy.js`: one place for secret patterns, one-way redaction, one-way AI placeholders, secret file names, `~` for home paths
- [x] `secret-scan.js` + `npm run secrets:scan` + `.githooks/pre-commit` (stops a commit with a staged secret; fails closed if the scan can't run)
- [x] Test fixtures build fake secrets at runtime; `SECRET` marker renamed `SCREEN_MARKER`
- [x] Smoke suite: clear "Ollama isn't running" precondition instead of a 3-minute timeout
- [x] First-commit dry run on a throwaway copy: 121 files, nothing risky, `.env` ignored, scan clean

### Step 1: The learner's first commit ✅ (2026-11-28, done by the learner)
- [x] `git init -b main` → `git status --short --ignored` → `git check-ignore -v mentor/.env` (printed `.gitignore:7:.env`)
- [x] `git add .` → `npm --prefix mentor run secrets:scan` (exit 0: 123 staged files, no secrets) → `git diff --cached --stat`
- [x] `git commit -m "chore: initial commit of CODE_HERO workspace and Kiritan"` → root commit `6eab847`, 123 files
- [x] `git config core.hooksPath .githooks` (every future commit gets scanned)

**Checked afterwards (read-only):**
- The working tree is clean; `.env.example` is the only env-style tracked file.
- The index stores LF for all files, and the hook stays LF even after a fresh checkout.
- A throwaway clone (where Git rewrote the text files with CRLF) passed the unit suite: 193 tests, 192 pass, 0 fail, 1 skipped.
- The dry run counted 121 files because `m0-baseline.md` and `m0-plan.md` were written 3–4 minutes after it.

**Findings:**
- [x] **Fixed in Step 2.** **Gap (detection, fails open):** the scanner skips files with NUL bytes as binary, so a **UTF-16** file is never scanned. PowerShell 5.1's `>` writes UTF-16. Measured: a fake key in UTF-16 LE and BE files with a BOM was missed, while the UTF-8 copy was found. Those skipped files still count toward "N staged files checked". None of the 123 committed files were affected: Git sees all of them as text. **Proposed fix (needs approval):** decode UTF-16 with a BOM, and list any file that wasn't scanned by name.
- [ ] The hook is stored as mode `100644`. Git for Windows runs it anyway (it checks the `#!` line), but macOS, Linux and WSL ignore a non-executable hook. Learner's fix: `git update-index --chmod=+x .githooks/pre-commit`.
- `core.hooksPath` is local config. It isn't cloned, so every new clone needs `git config core.hooksPath .githooks` again, and `git commit --no-verify` skips the hook. The hook prevents **accidents**; it doesn't enforce anything.
- PowerShell's execution policy blocks `npm.ps1`. Run `npm.cmd` from PowerShell, or the learner changes the policy themselves.

### Step 2: Secrets never leave the machine ✅ (2026-11-28)
- [x] Every AI request (all providers) uses **one-way placeholders** (`⟦REDACTED:rule#n⟧`): `protectMessages` in `core.askAI`, the only door for Groq and Ollama. No lookup table is kept.
- [x] Prompt rule: placeholders are hidden secrets; never copy them; use `process.env.NAME` + `.env.example`. Added to the system message only when something was hidden.
- [x] **No automatic restoration of real secrets.** A proposal containing a placeholder is **blocked**:
  - no Accept button (not even "anyway"), and Accept is refused in code for the window, voice and VS Code
  - never sent to VS Code
  - **🔑 Move it to .env** rewrites the code to `process.env.NAME` and adds `NAME=fake-value` to `.env.example`
  - the learner types the real value into `.env`; Kiritan never writes `.env`
- [x] Hard-coded secret detection → 🔑 warnings in live comments (`live.js`) and review notes (`secretWarningsFor`)
- [x] Diffs in Kiritan's window mask secret-looking text (removed/unchanged lines come from the learner's file); Accept writes `after`, never the diff
- [x] Redaction before writing: `writeLog`, `appendActivity`, `recordEvent`, `teaching.json`, `errors.log` + error popups (`describeCrash`), provider error text (`cloud.js`), the Git coach (now uses `privacy.js`)
  - home path → `~` in logs and `errors.log`
  - **not** in `teaching.json` (it stores real paths to find files after a restart)
  - **not** in AI requests (see limitations)
- [x] Known exact secrets from `mentor/.env` registered at startup (key-like names + URL passwords only; counted per owner, forgotten at shutdown)
- [x] Tests: planted secrets of every type absent from fake Groq/Ollama request bodies, logs, `errors.log`, `teaching.json` and window events; placeholder proposals can't be accepted; the window test checks the blocked card and the Move flow with screenshots

**Found while building Step 2:**
1. **Self-flag again:** `privacy.js` flagged its own name table (`"bearer-token": "API_TOKEN"`) when the hook test committed it. Fix: a value shaped like an env-var **name** (case-sensitive `ALL_CAPS_WITH_UNDERSCORES`) is a name, not a secret. Trade-off: a real password written like `THAT_ONE` is missed. Regression test added.
2. **A secret hidden in one place but visible in another:** the flow test put a password in the code AND in a plain-language question. The code copy was replaced, but the question copy reached Ollama, and later the log. Fixes:
   - a value found anywhere in a request is hidden everywhere in it (6+ characters only)
   - a one-way `mask` hides it in that job's title and log entry
3. **The only way forward was off screen:** the first screenshot had 🔑 Move it to .env below the diff. It moved into the explanation box, and the window test checks it's visible without scrolling.
4. **`.env.example` couldn't be written:** Code with me blocked every `.env*` path, including the template (planner build steps silently skipped it). Only `.env.example` is allowed now; `.env` stays blocked.
5. **Self-review: blocking makes false alarms expensive.** A false alarm like `const TOKEN_KEY = "authToken"` (a localStorage key name) would put placeholders into the AI request, the AI copies them back, and every proposal for that file would be blocked. Two precision rules, for the **generic** rules only (the ones that match on a variable name):
   - camelCase/kebab-case letters-only values (`authToken`, `x-auth-token`) and ALL_CAPS env-var names are names, not secrets
   - a generic value is hidden "everywhere in the request" only if it contains a digit or a symbol

   Provider key formats, URL passwords and `.env` values are unaffected (`mySecretPass` in a URL is still a password).
6. **My own test fixture would have blocked the learner's commit:** a literal toy database URL with a one-letter password in a new test. (A final scan then caught the same mistake twice more: in this very line, which first quoted the URL, and in three precision-test inputs. All are built at runtime or described in words now.) The Commit coach flagged it during the build window test. Fixed by building it at runtime (the Step 0 hygiene rule), and a scan of every changed file is now clean.
7. **Step 1 changed the environment for one window test:** `projects/` is now inside CODE_HERO's repository, so the build test's "no repository yet" check found CODE_HERO's repo. The test now sets `GIT_CEILING_DIRECTORIES` to `projects/` to make its assumption explicit (checked: Git for Windows honors it).
8. **A test that hung instead of failing (old harness bug, not Step 2):** the build suite waited 25 minutes in `quit()`. The window closed before answering a DevTools call, and the helper waited forever for that answer. Fixes in `tests/e2e/cdp.mjs`:
   - a closed connection settles every waiting call
   - `quit()` waits at most 3 s
   - each suite in the baseline run is wrapped in `timeout`
9. **The real VS Code suite was blocked by VS Code's own state:** VS Code's TypeScript checker wasn't applying `lessons/phase-1-javascript/jsconfig.json` (no `print` error at all, and a browser-only hint), so 3 checks couldn't pass. **Resolved:** after a VS Code reload the unchanged test passed 8/8. *The real cause was found in Step 3 (finding 6): the test reused the path of a deleted file whose tab stayed open. Each run now uses a new folder name.*

**Limitations kept (documented, tested where possible):**
- A password that appears **only** in a plain sentence isn't recognized (a test documents this).
- The home path can reach the AI inside terminal output or error text. Replacing it would silently change real paths in proposals.
- Images (screenshots for Look) can't be redacted. They are local-only.

### Step 3: Audit log (detection, not prevention) ✅ (2026-11-28)
- [x] `audit.js`: JSON Lines, **HMAC-SHA256** chain (`prev` + `mac`, canonical JSON with sorted keys). Records can only be **appended** (`record()`); there's no edit or delete API. Records hold labels and counts, never contents: details are scrubbed (`privacy.scrubDeep`) and strings are capped at 500 characters.
- [x] **Safe key initialization:**
  - a 32-byte key from `crypto.randomBytes`, created once with exclusive create (`wx`); a second process uses the first one's key
  - an unreadable or wrong-sized key → **unverifiable**, shown, NOT replaced
  - **stricter than planned:** a *missing* key while a log exists is also unverifiable; a new key only comes from an explicit reset
- [x] **Restrictive Windows ACLs** on the key folder `%APPDATA%\CODE_HERO\audit-secure\`:
  - `icacls /inheritance:r` + full control for the current user and SYSTEM, by **SID** (names differ between Windows languages)
  - on the **folder**, so the key and anchors inherit it: renaming a temp file over the anchor would otherwise drop a file-only ACL on every update. Measured: the folder gets `D:PAI(...SY)(...you)` and the files inside get `ID` entries.
  - Kiritan **checks** the folder, the key and the anchor at startup and warns in one sentence if they were widened. `npm run audit:acl` fixes it.
  - Limitation: programs running as you can still read the key; admins can take ownership.
- [x] **Anchor** `{segment, seq, mac}` + its own `anchorMac`, one per log folder, written temp-then-rename after each record
- [x] **Crash between the log write and the anchor update:** exactly one record ahead (anchor = the previous record) is accepted, the anchor is updated, and `anchor.advanced` is recorded. Two ahead, or any other mismatch → failure (tested).
- [x] **Never re-anchors automatically after a failed check.** Recording pauses, and the log and anchor stay byte-for-byte (tested in unit and window tests). `npm run audit:reset -- --reason "..."` keeps the broken files in `audit/broken-<time>/` (and a broken key as `audit.key.broken-<time>`) and starts a new chain with `audit.reset` + the reason.
- [x] **Visible failures:**
  - a red line in the Today tab (*"🛡 Audit check FAILED: line 2 of audit-000001.jsonl was changed …"*)
  - a speech bubble at startup, plus a startup status message. "Ready!" later replaces the status message; the bubble and the red line stay.
  - `npm run audit:verify` exits 1 (and 2 when it can't check)
- [x] Rotation at 5 MB: `rotate.close` / `rotate.open`, plus a signed manifest of closed files with each file's SHA-256. A crash mid-rotation is completed at the next write.
- [x] Retention: audit files are kept 12 months (365 days). A prune writes a `retention.pruned` record, then a manifest tombstone, **then** deletes. *Daily `.md` log retention (90 days) stays in Step 7, where the checklist lists it.*
- [x] Concurrency: an in-process write queue + a cross-process lock file (exclusive create), with stale-lock detection (owner process gone or over 30 s), recorded as `lock.stale`. **`open()` also runs under the lock** (found while planning the tests, see below).
- [x] Incomplete writes: one write + `fsync` per record. A partial last line is quarantined (bytes kept in `audit/quarantine/`), cut back, and recorded as `chain.repaired`. A complete record missing only its newline is completed instead.
- [x] External witness: `npm run audit:anchor` appends the head to `mentor/docs/audit-witness.md` (Git-tracked, the learner commits it). `verify` checks it. A reset adds a visible marker line.
- [x] Tests (`audit.test.js`, 19 tests), covering:
  - an edit, an insertion/duplicate and a deletion in the middle, a cut-off end, a deleted log, whole-file replacement
  - an anchor that was changed or is missing
  - a crash between writes (one ahead accepted, two ahead failing)
  - never re-anchoring, and reset (needs a reason, keeps files)
  - the key (exclusive create; wrong-size and missing keys never replaced)
  - rotation (a closed file changed, a manifest changed)
  - an unrecorded prune and a real prune with tombstones
  - partial lines
  - two writers (two instances and two real processes)
  - a stale lock
  - the witness: catches a key holder's rewrite, and without it that rewrite is honestly undetectable
  - real Windows ACLs (a widened ACL reported and fixed)
  - the CLI exit codes
  - Kiritan's own records (no question text) and the startup announcement
- [x] Window test `tests/e2e/audit.e2e.mjs`: the Today line; a tampered log is red, recording pauses, and log + anchor are unchanged; a folder that isn't restricted gives a short warning. Screenshots checked.

**What gets recorded:** `kiritan.started/stopped`, `ai.request` (kind, brain, model, hidden secret count, fallback), `proposal.created/refused/accepted/rejected/undone/moved-to-env` (ids and file labels), `code.run` (what ran, file label, result), `sql.check`, plus the log's own events (`anchor.advanced`, `chain.repaired`, `lock.stale`, `rotate.*`, `retention.pruned`, `audit.reset`).

**Found while building Step 3:**
1. **In Git Bash, `whoami` is a different program** (MSYS's), so the code calls `C:\Windows\System32\whoami.exe` and `icacls.exe` by full path.
2. **A concurrency bug in my own design:** `open()` repaired, checked and advanced the anchor outside the lock. A second Kiritan starting during a write could have quarantined the other's half-finished line. Now done under the lock (a synchronous variant, at most 5 s).
3. **A legitimate reset would fail the witness forever** (old lines describe the old chain). Fix: the reset appends a marker line to the witness file, and only lines after the last marker count. Committing it makes the reset visible in Git.
4. **Screenshots caught an unreadable permissions warning** (a wall of raw account IDs, per file). Now it's one sentence. Then the new length check caught 493 characters, so unknown accounts are counted ("2 other accounts") instead of listed.
5. **Old tests assumed `logs/` held only files** (the cloud test crashed with `EISDIR`). It now reads every subfolder, including the audit log, and also proves the Groq key never reaches the audit log.
6. **The real cause of the VS Code suite failures (Step 2, finding 9):**
   - The test deletes its throwaway `hello.js` at the end, but VS Code keeps that tab open. The deleted file then becomes a loose file with browser settings, with no jsconfig, so there's no `print` error.
   - Recreating the *same path* in the next run kept those settings. That's why it failed until a reload, passed once after the reload, and failed again.
   - **Fix:** a new folder name every run (`_e2e-vscode-<id>`). Verified: 8/8 twice in a row with no reload.
   - The earlier "reload VS Code" advice only treated the symptom.
7. **Observation for Step 4:** this laptop's Temp folder permissions include Administrators and 2 other local accounts. A folder made under `%TEMP%` inherits them (that's what the window test's "loose" folder showed). The sandbox (Step 4) creates temp folders, so it should restrict them the same way. Nothing on the machine was changed.

**Limitations kept:**
- A program running as you can read the key and re-sign the whole log. Only history before the last committed witness line is then protected.
- Deleting everything (logs + key + anchor) looks like a fresh start unless a witness exists.
- Stale-lock cleanup is best effort.
- The ACL check stops other accounts, not admins taking ownership.

### Step 4: Sandbox T1 (prevention against accidents, mitigation, fail closed): built but not switched on yet ✅ (2026-11-28)
- [x] `sandbox.js`: a **fresh folder per run** in `%LOCALAPPDATA%\CODE_HERO\sandbox\run-<random>`
  - The sandbox folder itself is restricted to you + SYSTEM (Step 3 finding: `%TEMP%` lets other accounts in). If its permissions were widened it's recreated, which is safe because it only holds temporary runs.
  - Approved files are copied **by content**: `lstat` must show a regular file, `realpath` must stay inside the approved source folder, the opened file's ID must equal the checked one, and allowed types and sizes are enforced, with safe destination paths.
  - Nothing is copied back; the run folder is deleted, and leftovers older than 1 h are cleaned up.
- [x] `node --permission`: **read** = the run folder, **write** = only its `work/` subfolder, so the preload and reporter in `.kiritan/` can't be changed on disk
  - `--max-old-space-size=256` (a heap limit only), `--require no-network.cjs`
  - a minimal environment built from scratch (no `NODE_OPTIONS`, no keys) + neutral Windows variables (finding 2)
  - `execFile` with no shell, a timeout, a 1 MB output cap, and `node` resolved to its full path (finding 3)
- [x] `sandbox/no-network.cjs` = **accident prevention only**. It blocks:
  - `net`, `http`, `https`, `http2`, `tls`, `dgram`, `dns`, `inspector`, for `require` **and** `import`, via `module.registerHooks`
  - `fetch`, `WebSocket`, `EventSource`
  - `process._debugProcess` / `_debugEnd`
  - **signals to other processes** (finding 1)
  - adding more module hooks, and `process.getBuiltinModule` for those modules

  23 bypass attempts were all blocked, in ESM and CommonJS. Unknown ones may exist.
- [x] Memory watchdog (best effort, `tasklist` every 1 s, 512 MB). **Measured:** a slow Buffer bomb was stopped at 537 MB; a fast one (200 MB every 50 ms) reached **2.7 GB** in 1.5 s before it was stopped. Documented as incomplete: a hard limit needs a Job Object (T3).
- [x] **One sandbox process per test file:** `runTestFile()` with `--test-isolation=none` and Kiritan's reporter as a `file://` URL (finding 5). A real lesson test with `_kit` runs 6/6 with the reference solution and fails with the `print` bug.
- [x] **Self-test, fail closed:** 14 checks, about 130 ms:
  - reading or writing outside, changing the helper files
  - starting a program or a worker
  - a network module, `fetch`
  - `_debugProcess`, signalling Kiritan, `process.binding`
  - the minimal environment, neutral variables, the permission API
  - writing inside work/ must be **allowed**

  If anything is wrong, `run()` refuses and returns `failClosed` with the reason. *Showing it at startup and refusing lesson code **and** AI code there is Step 5 (switching the callers).*
- [x] Negative tests (`sandbox.test.js`, 16 tests):
  - every item above
  - a **junction** in the source folder refused, plus files outside it, unsafe paths, wrong types, oversize files
  - a **parent environment secret invisible**
  - a **heap bomb** and a **Buffer bomb**
  - an **infinite loop**, a 1 MB output flood
  - Stop (abort)
  - nothing copied back
  - a **fake old Node** (ignores `--permission`) and a missing Node, both failing closed
  - real Windows ACLs on the sandbox folder

**Found while building Step 4:**
1. **Under `--permission`, sandboxed code could signal any process, including Kiritan (its parent).** Measured with a victim process. `no-network.cjs` now guards `process._kill`, which `process.kill` uses; the original stays in the preload's closure. Tested: the victim survives.
2. **A "minimal" environment wasn't minimal on Windows.** libuv copies 11 system variables (USERNAME, USERPROFILE, PATH, …) from the parent when they're missing. The self-test caught it and failed closed. Now the sandbox sets them itself with neutral values (`USERNAME=kiritan-sandbox`, home = the run folder). Limit: `os.userInfo()` and `os.hostname()` ask Windows directly and still show your user and PC name.
3. **An empty PATH broke finding `node`.** libuv looks the program up with the *child's* PATH, so `node` is now resolved with Kiritan's PATH first.
4. **A file reached through a junction looks like a normal file to `lstat`** (measured). Only `realpath` shows where it really lives, so the copy check uses both.
5. **On Windows, `--test-reporter` needs a `file://` URL**, not a path.
6. **My first attack run had broken tests.** It was ESM, where `require` doesn't exist, and `process.mainModule` was simply undefined, so "ALLOWED" was a false alarm. A rerun in CommonJS really exercised those attacks: all blocked. Lesson: check that a security test *actually attacked* before trusting its pass.

**Limitations kept:** seat belt, not boundary; accident prevention, not network isolation (the T2 firewall is optional Step 6); `os.userInfo()` shows your user name; a fast memory spike can go far before the watchdog acts; no CPU or process-count limits (T3); the copy check narrows but can't close time-of-check/time-of-use; results are **reported by the sandboxed run**, since code in the same process could print fake results (a trusted harness is a follow-up). Python is never run (adjustment C).

### Step 5: Switch on the sandbox (tag `pre-sandbox` first) ✅ (2026-11-28)
- [ ] The learner tags `pre-sandbox` on `aa72220` (the Step 4 commit, before the switch): `git tag pre-sandbox aa72220`
- [x] `runSnippet`, `runNodeTests`, `verifyFile` (the lesson **run**), `runExerciseTests` → `sandbox.js`
  - Callers: `core` (`checkFile`, `testsFor`, `checkSuggestedCode`), `cowork` (4 places), `teaching` (through core), and the benchmark.
  - **No fallback:** without a sandbox, or if its self-test failed, these functions **don't run anything** and return a "not run" result with the reason. A forgotten caller can't run code outside.
  - Syntax checks (`node --check`) stay outside: they only parse.
  - The lesson folder's own small files are copied in (never secret files), so `require("./helper.js")` and data files still work. Exercise tests get `_kit` + the exercise folder with their layout; unsaved code replaces the saved file in the copy only.
- [x] **Test-result integrity (adjustment A):**
  - Every run result is labeled **"reported by the sandboxed run"**: the evidence bar, the test panel, the AI's facts, Code-with-me checks, Kiritan's own code check. Never "verified".
  - **Tests the AI wrote never prove anything** (`proves: false`), and neither does AI code that runs without crashing. Only the lesson's **hand-written** exercise tests can set `proves`, and they're still labeled sandbox-reported. `testsProveIt` and `provedWorking` are also false when the sandbox blocked something.
  - A **trusted test harness** (results collected outside the process under test) stays a **follow-up milestone**.
- [x] Denials → *"⚠ Blocked by the sandbox: it tried to write outside its sandbox"* in the evidence bar; *"⚠ blocked: … Don't accept it"* fails a Code-with-me proposal's checks; *"⚠ blocked: … Don't trust Kiritan's code"* for her own code
- [x] Today tab: *"🔒 Sandbox: self-test passed (seat belt, not a security boundary)"*, red when unavailable (plus a speech bubble and a startup message), and the audit line. The self-test runs in the background at start; `sandbox.selftest` is recorded in the audit log.
- [x] Window test `sandbox.e2e.mjs`: the Today line, a blocked write (nothing written), the sandbox label on a normal error, and **fail closed** (red line; the lesson file really didn't run). Screenshots checked.
- [x] Full baseline rerun (numbers in `m0-baseline.md`)

**Found while building Step 5:**
1. **A Step 3 bug that only showed under the new load.** The audit log's cross-process lock failed now and then with `EPERM`. On Windows, *creating* a file while another process is still *deleting* the same name ("delete pending") gives "access denied", not "already exists". Now that's treated as "busy, try again". Verified: 8 runs in a row, then 3 rounds of 4 parallel copies (12/12), then the full suite twice.
2. **Cleanup order matters with background processes.** A test deleted its folder while the sandbox self-test was still running inside it (`EPERM`). `Mentor.shutdown()` now waits for sandbox processes (`sandbox.idle()`, at most 5 s with an unref'd timer). The test shuts down explicitly before deleting.
3. **Concurrent first runs share one self-test** (a cached promise), instead of starting two.

### Step 6 (optional, needs the learner's UAC approval): T2 firewall ✅ (2026-11-28, the learner approved the UAC prompt)
- [x] A copy of `node.exe` in `mentor/sandbox/bin/` (Git-ignored, about 90 MB). Re-copied at start when the real one changed (size and timestamp recorded in `mentor/cache/sandbox-firewall.json`); every re-copy is recorded as `sandbox.node-copied` in the audit log.
- [x] **Two** rules for that path only, created with **one** UAC prompt: `Kiritan sandbox (T2) - block outbound` and `... - block inbound` (inbound added as cheap defense in depth).
  - `npm run sandbox:firewall -- setup` is a dry run; `-- setup --yes` does it.
  - `-- remove --yes` undoes it (one prompt).
  - Elevation uses `-EncodedCommand`, so the execution policy is untouched.
- [x] **Measured** with the same probe, real `node.exe` (control) vs the copy, with no JavaScript block involved:

  | | Control | Copy |
  |---|---|---|
  | TCP to the internet (1.1.1.1:443) | connected | **blocked** (EACCES) |
  | TCP to 127.0.0.1 | connected | **connected (localhost isn't filtered)** |
  | DNS lookup through Windows (svchost) | resolved | **resolved (not filtered: the DNS Client service does the lookup)** |
  | DNS directly over UDP (1.1.1.1) | resolved | **blocked** (timeout) |
- [x] The self-test checks T2 when it's set up (17 checks): the copy exists, the firewall is on for the current network, and both rules exist, are on, block, have the right direction and name the copy. Any problem → **fail closed** (`tests/firewall.test.js`). Reading rules needs no admin (`netsh`, measured).
- Limits added to the Windows list: #12 localhost, #13 DNS through Windows, #15 English `netsh` field names.

### Step 6: what I found
1. **Windows' DNS rule belongs to `svchost.exe`**, a hint that a per-program rule can't stop name lookups. The measurement confirmed it.
2. **Reading firewall rules works without admin**, so the startup check never needs a UAC prompt.

### Step 7: Retention, documentation, final verification ✅ (2026-11-28; the learner tags `m0`)
- [x] Daily `.md` log retention: logs older than `logs.retentionDays` (90) are deleted at start, each deletion recorded as `retention.log-pruned` **first**. If the audit log isn't recording (a failed check), nothing is deleted (fail closed). Tested in `audit.test.js`.
- [x] [security.md](security.md): the threat model, every protection labeled prevention / detection / mitigation / fail closed, all 15 Windows limitations, what isn't protected, and commands to check it yourself
- [x] [m0-report.md](m0-report.md), README security section, CLAUDE.md, PROGRESS.md
- [x] Full baseline rerun (numbers in `m0-baseline.md`) → **the learner tags `m0`**

## Python rule (adjustment C)
- **AI-generated Python code is never executed** until T3 (AppContainer + Job Object) or another **tested** OS-level isolation exists. Python has no equivalent of Node's permission model.
- Python learning and code generation may proceed **without execution**: syntax checks with Python's own parser are allowed only if they don't execute the code (to be designed in M6), plus reading, explaining and reviewing.
- T3 research is a prerequisite milestone before M6's execution features.

## Windows-specific limitations (keep in every security doc)
1. **Junctions** can be created without admin. Handled by copying into a fresh folder instead of granting access to real folders; same-user malware swapping files during copying remains possible (time-of-check / time-of-use).
2. **Node's permission model** is a seat belt; documented bypasses include `process._debugProcess` and existing file descriptors; unknown bugs may exist. It also doesn't stop signals to other processes (measured in Step 4; the preload guards them).
3. **The network isn't restricted** by Node 24; the preload prevents accidents only; T2 (the firewall) may not cover localhost.
4. **No real memory or process-count limit** without Job Objects (T3); `--max-old-space-size` limits the V8 heap only (a 1 GB Buffer test went through a 64 MB limit). The watchdog polls once a second: a fast Buffer bomb reached 2.7 GB before it was stopped (Step 4).
5. **Windows 11 Home**: no Windows Sandbox and no Hyper-V; WSL2 is possible but heavy.
6. **The ACLs on the key and anchor** stop other users, not programs running as you.
7. **Defender** may slow or lock temp files (cleanup retries).
8. **The T2 copy of `node.exe`** must be re-copied after Node updates; an admin can delete the firewall rule.
9. **PowerShell 5.1** writes UTF-16 with `>>`, so never use it for `.gitignore` or config files.
10. **PowerShell variable names ignore case** (`$p` overwrites `$P`): a bug seen while testing M0.
11. **libuv copies 11 system variables** (USERNAME, USERPROFILE, PATH, …) into a child's environment when they're missing, so the sandbox sets them itself with neutral values. `os.userInfo()` and `os.hostname()` still show the real user and PC name.
12. **Windows Firewall doesn't filter localhost** (measured in Step 6: the blocked copy still connected to 127.0.0.1).
13. **DNS lookups go through a Windows service** (svchost), so a per-program firewall rule doesn't stop them (measured in Step 6).
14. **The audit lock**: creating a file while another process deletes the same name gives "access denied" ("delete pending"); handled as "busy" (Step 5).
15. **netsh field names are English** on this laptop; on another Windows language the T2 check can't read the rules and fails closed.
