# Learning Progress

**Current phase:** 0–1 (Tools + JavaScript basics)
**Weekly time:** about 5 hours
**Next up:** commit M1 Step 6 + tag `m1` → change the kiritan_checker password → fix and save Lesson 01 (`print` → `console.log`) → plan and build the shop API with Kiritan

## Skills checklist

### Phase 0: Tools
- [x] Node, Git, Python installed
- [ ] Terminal basics: cd, ls, mkdir
- [ ] Git: init, status, add, commit, log
- [ ] Push code to GitHub

### Phase 1: JavaScript
- [ ] Run a JS file with Node
- [ ] Variables, strings, numbers, booleans
- [ ] Functions
- [ ] if / else
- [ ] Arrays and loops
- [ ] Objects
- [ ] DOM (HTML + JS in the browser)
- [ ] fetch and async/await

## Session log

### 2026-11-09: Kickoff
- Set goals and picked the JavaScript-first roadmap.
- Checked tools: Node v24, Git and Python are installed. Git is already configured.
- Created the mentorship setup (CLAUDE.md, this log) and Lesson 01.
- Next: do Lesson 01, get a code review, then make the first Git commit.

### 2026-11-09: Free mentor app
- Built CODE HERO Mentor (`mentor/`): a free local AI (Ollama, gemma3:4b) that reviews code on save, speaks with the Windows voice, answers questions and reads screenshots.
- Tested it: it caught a missing `return` and an off-by-one loop bug, and read an error from a screenshot.
- Optional later: `ollama pull gpt-oss:20b` for senior mode (about 14 GB).
- Next: start the mentor, do Lesson 01 with it running, then make the first Git commit.

### 2026-11-09: Floating Kiritan mentor (v2)
- Upgraded the mentor to a floating window with 東北きりたん's portrait and VOICEVOX voice (GPU mode, about 0.4 s per sentence).
- Added Review / Code / Today tabs, fix-line highlighting, the 👀 Look button with Windows OCR, screen watch (OCR + error patterns), and an EN/JP voice toggle.
- Tested end to end: review in 4 s, voice played, window hidden from its own screenshots, 4/4 screen-watch test screens correct.
- Next: double-click `Start-Mentor.cmd`, do Lesson 01 with Kiritan watching, then make the first Git commit.

### 2026-11-10: Kiritan Phase 1 (stability and honesty)
- Kiritan misdiagnosed the `print` bug in the first real session (invented an error, said "fixed"). That became the main regression test.
- Built a fact layer (real checks plus a fact-checker), a priority queue with Stop, Learning vs Engineering Review modes, a test suite (43 tests), e2e tests and a model benchmark. Report: `mentor/docs/phase-1-report.md`.
- Lesson 01 is still open: `hello.js` uses `print(...)`, which doesn't exist in JavaScript. Run `node hello.js`, read the error, and fix it.

### 2026-11-10: Kiritan Phase 2 (VS Code awareness)
- Kiritan now knows the file open in VS Code (including unsaved changes), the selection, VS Code's errors, and failed terminal commands. Extension: `kiritan-vscode/`. Report: `mentor/docs/phase-2-report.md`.
- VS Code now underlines `print(...)` in red as you type. Hover over it to read the message. That's the same bug as in Lesson 01.
- Two quick checks for you: run `node hello.js` in VS Code's terminal with Kiritan open, and right-click inside `greet` → *Kiritan: Explain this function*.

### 2026-11-11: Kiritan Phase 3 (teaching engine)
- Kiritan now teaches: 🎓 Teach (8 steps + quiz), 🤝 Pair (step by step), 🐞 Debug (from a real error), and a 💡 hint ladder (question → concept → pseudocode → blanks → solution only after trying). Report: `mentor/docs/phase-3-report.md`.
- **Lesson 01 now has tests:** run `node --test` in `01-hello`. Your current code passes 1 of 6 (`greet` is right; `print` crashes the rest).
- **New Lesson 02** (`02-scores`): arrays, loops and edge cases, with 9 tests.
- Next: fix Lesson 01 with the tests, try 🐞 Debug on the crash, then start Lesson 02.

### 2026-11-11: Kiritan Phase 4 (voice tutoring)
- You can now **talk to Kiritan**: press 🎤 or **Ctrl + Alt + Space**, speak, press again. It works offline with the speech recognizer built into Windows. Try "teach me loops", "run the tests", "more help" and "next step". Report: `mentor/docs/phase-4-report.md`.
- She now speaks sentence by sentence (she starts sooner), never reads code aloud, and has ⏸ / ▶ and a speed button under her bubble.
- Optional: `npm run setup:whisper` (inside `mentor/`) shows what the more accurate Whisper recognizer would download (about 157 MB). Nothing is installed unless you add `-- --yes`.
- A QA lesson from this phase: the recognizer heard the test file perfectly but heard **nothing** through the mic. Saving and comparing the recorded audio showed the browser's "noise removal" was damaging clear speech. Comparing the input and output of each step is how you find where a bug enters.
- Next: fix Lesson 01 out loud. Say "debug this" with `hello.js` open, follow her steps, then say "run the tests".

### 2026-11-13: Kiritan Phase 4.5 (Groq brain + Code with me)
- You asked for a mentor that **codes with you**, not one that only reads your screen. Built: **Groq as the main brain** (free plan, `gpt-oss-120b`) with your laptop's model as backup, and **Code with me**: 🔧 Fix my code, ✍ Write it, 🧪 Write tests, ✍ Write this step. You see a diff, she shows what was really checked, and you Accept or Reject. In `lessons/` she asks "hint first?" first. Report: `mentor/docs/phase-4.5-report.md`.
- **What you learned (CTO thinking):**
  - **Single point of failure.** Your first answer ("Groq is better for coding") was a reason to *use* Groq, not to *keep* Ollama. The full answer: never let one outside service be able to stop your product (no internet, limits, free plans ending).
  - **API keys are secrets.** They go in `.env`, never in code, chat or Git.
- **Good news:** your unsaved `hello.js` in VS Code now uses `console.log` instead of `print`. **Save it (Ctrl+S)** so the tests can see it.
- **Waiting on you:** the real Groq benchmark needs your key. Copy `mentor/.env.example` to `mentor/.env` and paste your key from console.groq.com. Then I run the benchmark (or you can: see README → Tests).
- **2-minute QA check, after reloading VS Code** (Ctrl+Shift+P → "Developer: Reload Window"):
  1. Create `projects/try/math.js` containing `function add(a, b) { return a - b }`.
  2. Hover the code, open 💡 or the right-click menu, and pick **Kiritan: Fix this**.
  3. Check that a diff opens, press **Accept**, then **Ctrl+Z**.
  4. Write down anything that felt wrong. That's your bug report.
- Next: save `hello.js` and run its tests. Then try **✍ Write this step** in a tiny project (for example, a function that finds the biggest number), and **read every diff before you accept it**.

### 2026-11-13 → 19: Kiritan Phase 4.6 (senior build partner)
- You said something was missing, and your log showed why: **Learning Mode hid the code Groq wrote for your shopping API**, and Code with me refused your backend (it's outside CODE_HERO). Both fixed.
- Then built what you asked for. Report: `mentor/docs/phase-4.6-report.md`.
  - **🟢 Live comments:** she names what you write in technical terms as you type ("Express route handler", "object destructuring") and warns about **SQL injection**.
  - **🏗 Plan a project:** file tree, PostgreSQL tables, endpoints, steps, then **🏗 Build this step**, with teaching notes on every file.
  - **🐘 SQL checks** on your own PostgreSQL 18.
  - **📝 Commit coach:** commit messages and Git safety. You run the commands.
- **What you learned:**
  - **pgAdmin isn't the database:** it's a tool to manage the PostgreSQL *server* (you already had PostgreSQL 18 running).
  - **Defense in depth:** your database had 3 layers of protection (localhost-only rules, a password, the firewall).
  - **Least privilege:** an app gets its own user that can only touch its own database, never the `postgres` superuser.
  - **`.env` vs `.env.example`:** real secrets vs the shareable template. (You put the key in the wrong one once; now you know why it matters.)
  - **SQL injection:** gluing user input into SQL text lets an attacker change the command. Use `$1` placeholders.
- **What was hard:** knowing what's missing when a tool "almost" works. Reading Kiritan's own log was what found the real bug: evidence beats guessing.
- **Next session (about 60 minutes):**
  1. **3-minute setup:** in pgAdmin, run the 2 SQL lines from README → PostgreSQL (one at a time), then add `KIRITAN_DATABASE_URL=...` to `mentor/.env`.
  2. Reload VS Code (Ctrl+Shift+P → "Developer: Reload Window") and restart Kiritan.
  3. **Save `hello.js`** (it's still unsaved with `console.log`; on disk it still says `print`).
  4. Type *"a shopping API with products and orders, using PostgreSQL"* → 🏗 Plan a project → Start building → 🏗 Build this step 1 → `npm install` → run it → 📝 Commit coach → `git init` and your **first commit**.

### 2026-11-28: PostgreSQL set up for Kiritan
- Created the `kiritan_checker` user and the `kiritan_sandbox` database in pgAdmin. Kiritan's SQL checks now run on your **PostgreSQL 18.4**: all 7 database tests pass, including the real one (bad SQL caught on the right line, nothing left behind, password never shown).
- **What you learned:**
  - pgAdmin's Query Tool Workspace needs a server connection (Host `localhost`, Port `5432`, User `postgres`).
  - **Transactions and atomicity:** running both lines together gave `CREATE DATABASE cannot run inside a transaction block` (SQL state 25001), and the whole block was undone, line 1 too. All-or-nothing is the "A" in **ACID**.
  - **Default credentials:** you used the example password from the README. It's harmless here (localhost only, limited user), but a known password is a classic security mistake. Kiritan now warns about it at startup.
- **Next:** change the password (`ALTER ROLE kiritan_checker PASSWORD '...';` in pgAdmin, then update `mentor/.env`), restart Kiritan, save `hello.js`, then plan the shop API.

### 2026-11-28: Kiritan 2.0, M0 Step 0 (foundation before Git)
- Approved the M0 design (v2 + adjustments A–D). Plan: `mentor/docs/m0-plan.md`. Exact test baseline: `mentor/docs/m0-baseline.md`.
- Step 0 built the safety net for your first commit:
  - a secret scanner for **staged** files (`npm --prefix mentor run secrets:scan`)
  - a pre-commit hook that stops a commit with a secret
  - better `.gitignore` rules
  - `.gitattributes` for line endings
  - `privacy.js`, the one place for finding and hiding secrets
- A dry run on a throwaway copy showed what your first scan would say. It found 8 false alarms, which are now tuned away and covered by tests, and confirmed `.env` is ignored.
- **What you learned:**
  - **staged vs working tree** (a fix you didn't `git add` again isn't in the commit)
  - **precision vs recall** in security scanners
  - **line endings** (LF vs CRLF)
  - why **documentation examples must use obvious placeholders**
  - why a **test baseline must be measured, not remembered**
- **Next (Step 1, yours):** follow "Step 1" in `mentor/docs/m0-plan.md`: `git init`, check the ignored files, `git add .`, run the secret scan, read the staged list, make your first commit, then turn on the hook.

### 2026-11-28: M0 Step 1, your first commit 🎉
- You ran Step 1 yourself: `git init`, checked the ignored files, staged 123 files, ran the secret scan (clean), read the list, and made commit `6eab847`. Then you turned on the hook.
- **You solved a blocker yourself:** `npm` was blocked by PowerShell's execution policy, so you used `npm.cmd`.
- **What you learned:**
  - Expected **output** isn't a **command**: typing `gitignore:7:.env` made PowerShell look for a program with that name.
  - PowerShell's execution policy (`npm.ps1` vs `npm.cmd`).
  - Git's pager: press `q` to leave it.
  - The `!!` lines show what Git ignores.
  - How Git stores LF but gives Windows CRLF.
- **Found afterwards:** the secret scanner skips UTF-16 files without telling you, which is a gap; the fix waits for your approval. The hook file also isn't marked executable for macOS and Linux.
- **Next:** decide on the UTF-16 fix, then your second commit (the first one the hook really checks), then Step 2.

### 2026-11-28: M0 Step 2, secrets never leave the machine
- **Built (all by code, not by the AI):**
  - Every AI request (Groq and Ollama) gets one-way placeholders like `⟦REDACTED:groq-key#1⟧` instead of keys and passwords.
  - A proposal that copies a placeholder is **blocked**, and **🔑 Move it to .env** turns it into `process.env.NAME` + `.env.example`. You type real values into `.env` yourself.
  - 🔑 warnings in live comments and reviews.
  - Secrets hidden in logs, `errors.log`, `teaching.json` and error popups.
  - The commit scanner reads UTF-16 now and names any file it couldn't read.
- **Tests:**
  - 210 unit tests: 209 pass, 0 fail, 1 skipped.
  - 7 window suites, 127 checks: all pass.
  - Real database: 8/8.
  - Real VS Code suite: 8/8 after a VS Code reload. Before that, VS Code's TypeScript checker wasn't using the lessons jsconfig, so VS Code never reported the `print` error.
- **Committed by you** in 4 commits, one change each (`e060ed7` → `c5374f3`).
- **What you can learn from this step:**
  - **Tests find what reviews miss:** a password typed in a question was hidden in the code part of the same request but not in the question. A test caught it.
  - **Blocking makes false alarms expensive**, so detection rules need precision (`authToken` is a name, not a secret).
  - **Write tests that document limits**, not only successes: a password ONLY in a plain sentence isn't recognized, and a test says so.
  - **A hanging test is worse than a failing one:** every wait needs a time limit.
  - **Environment changes break tests:** your `git init` changed what one test saw.
- **Next:** Step 3 (the audit log) when you say go.

### 2026-11-28: M0 Step 3, the audit log (detection, not prevention)
- **Built:**
  - Kiritan keeps a signed, chained record of what she does: AI requests, proposals, code runs, SQL checks.
  - The key and an anchor live in `%APPDATA%\CODE_HERO\audit-secure\`, which allows only you and SYSTEM.
  - Any edited, inserted, deleted or cut-off record shows as a **red line in the Today tab**. Recording then pauses, and nothing is "fixed" automatically: you decide, with `audit:reset -- --reason "..."`.
  - A witness file you commit protects history even against someone with the key.
- **Tests:**
  - 229 unit tests: 228 pass, 0 fail, 1 skipped.
  - 8 window suites, 140 checks: all pass (new: audit).
  - Real VS Code: 8/8 twice in a row.
  - Real database: 8/8.
- **What you can learn from this step:**
  - **Detection vs prevention:** a signature doesn't stop a change; it makes a change visible.
  - **What a hash chain proves, and what it doesn't:** someone with the key can re-sign everything, so the witness in Git exists for that case.
  - **Race conditions:** two programs writing the same file need a lock, and my first design had a gap there.
  - **Screenshots catch what checks miss:** the warning text was technically correct but unreadable.
  - **Find the real cause, not the symptom:** "reload VS Code" only hid the stale-tab problem; a fresh folder name per run fixed it.
- **Next:** commit Step 3 (suggested commits in the report), start Kiritan once (it creates the audit key folder), then Step 4 (the sandbox) when you say go.
- **Committed by you** in 3 commits (`9ec2f61`, `ce73696`, `90f491b`). Every commit printed the secret-scan line, which proves the hook runs.

### 2026-11-28: M0 Step 4, the sandbox (built, not switched on yet)
- **Built:**
  - `sandbox.js` runs code in a fresh folder per run, copying only approved files by content (a junction is refused) and copying nothing back.
  - It uses Node's permission model (a seat belt, not a security boundary): read only its own folder, write only its `work/` folder, no programs or workers.
  - A preload blocks network modules, `fetch`, debugging and signals to other processes. That's accident prevention, not network isolation.
  - Limits: a timeout, a 1 MB output cap, a heap limit and a memory watchdog.
  - **A 14-check self-test fails closed:** if anything forbidden works, nothing runs at all.
- **Tests:** 245 unit tests: 244 pass, 0 fail, 1 skipped (16 new, all running real sandboxed processes).
- **What you can learn from this step:**
  - **Measure, don't assume:**
    - Node's permission model does NOT stop signals to other processes, so sandboxed code could have stopped Kiritan.
    - On Windows a "minimal" environment still leaked your user name.
    - A file reached through a junction looks normal to `lstat`.
  - **Attack your own protection,** and check the attack really ran: my first attack test was broken and gave a false "ALLOWED".
  - **"Best effort" in numbers:** the watchdog let a fast memory bomb reach 2.7 GB before stopping it. That's why a hard limit needs OS help (T3).
- **Next:** commit Step 4, then Step 5 (switch Kiritan's code runs into the sandbox) when you say go.
- **Committed by you** (`2970e57`, `aa72220`).

### 2026-11-28: M0 Step 5, the sandbox is ON
- **Changed:**
  - Your lesson files, exercise tests, Kiritan's own suggested code and Code-with-me tests now run **only** in the sandbox.
  - **No fallback:** if the sandbox's self-test fails, nothing runs at all (the Today tab says why in red).
  - Every result says **"reported by the sandboxed run"**.
  - **Tests the AI wrote can't prove code works anymore**; only your lessons' hand-written tests can.
  - A blocked action shows as **"⚠ Blocked by the sandbox: it tried to …"**, and makes an AI proposal fail its checks.
- **Tests (full baseline):**
  - 248 unit tests: 247 pass, 0 fail, 1 skipped.
  - 9 window suites, 149 checks: all pass (new: sandbox).
  - Real VS Code: 8/8.
  - Real database: 8/8.
- **What you can learn from this step:**
  - **Fail closed means "no fallback".** The easy mistake is "if the sandbox breaks, run it the old way", which quietly undoes the protection.
  - **Test integrity:** code running in the same process as its tests could fake the results, so "it passed" is a *report*, not proof.
  - **New load exposes old bugs:** the sandbox's extra processes made a hidden race in Step 3's lock appear (Windows "delete pending"), and a stress test confirmed the fix.
  - **Order of cleanup:** wait for background processes before deleting their folders.
- **Next:**
  1. Tag `pre-sandbox`: `git tag pre-sandbox aa72220`.
  2. Commit Step 5.
  3. Start Kiritan and look at the 🔒 line in the Today tab.
  4. Then Step 6 (optional firewall, needs your UAC approval) or Step 7 (retention + security docs + final check).
- **Done by you:** tagged `pre-sandbox` (→ `aa72220`) and committed Step 5 (`421cb4c`, `e912bf6`, `b01fb07`).

### 2026-11-28: M0 Steps 6–7, firewall (T2), retention, security docs → M0 complete
- **Step 6 (you approved the UAC prompt):**
  - The sandbox now runs its own copy of `node.exe`, and two Windows Firewall rules block network traffic for **that copy only**. Your normal Node.js is unaffected.
  - **Measured:** internet connections and direct DNS are blocked; **localhost and DNS through Windows are not** (a Windows service does the lookup). Both are written down as limitations.
  - The self-test now has 17 checks and fails closed if the rules disappear.
- **Step 7:**
  - Daily logs older than 90 days are deleted, each deletion recorded in the audit log first (nothing is deleted if the audit log is broken).
  - New docs: `mentor/docs/security.md` (what's protected, how, and what is NOT) and `mentor/docs/m0-report.md`.
- **Final full check:**
  - 255 unit tests: 254 pass, 0 fail, 1 skipped.
  - 9 window suites, 150 checks: all pass (the sandbox suite rerun after a test-only fix).
  - Real VS Code: 8/8.
  - Real database: 8/8.
- **Whole M0, in one day:**
  - Your project is in Git, with a secret-scanning hook.
  - Secrets stay out of AI requests and logs.
  - A tamper-evident audit log.
  - Every code run in a sandbox with an OS firewall layer.
  - Honest labels: "reported by the sandboxed run"; AI tests never prove anything.
- **What you can learn from this step:**
  - **Measure the protection you add:** the firewall stops the internet but not localhost or DNS, and you only know that by testing.
  - **A security doc lists what is NOT protected**, not just what is.
  - **Retention and audit work together:** deleting old data is fine, as long as the deletion itself is recorded.
- **Next:**
  1. Commit Steps 6–7, then `git tag m0`.
  2. Back to learning: fix `hello.js` (`print` → `console.log`), then the shop API project.
  3. M1 (providers + schemas) when you're ready.
- **Practice task (10 min):** run `npm.cmd --prefix mentor run sandbox:firewall -- measure` yourself, and explain each line of the table in your own words. Which line would worry you most as a security tester, and why?

### 2026-11-28 → 29: Kiritan 2.0, M1 "Providers, Privacy Routing & Reliability" (Steps 0–6)
- **Your decisions:** strict privacy (your code always stays on Ollama; Groq only gets general questions), unknown task kinds stay local, no "may train" providers, the 🌐 per-question opt-in, keep gemma3:4b as planner (decision A), plain-words secrets caught everywhere (decision B), the preview rule (never less private than the window showed), and a $0 budget.
- **What changed for you:**
  - Your code, files, terminal and screen never leave the laptop, even with a Groq key.
  - Press 🌐 for a general question. The line under the ask box shows where it goes before you send.
  - Groq problems never make anything less private. Kiritan never pays: at most 2 retries, and HTTP 402 switches Groq off.
  - The Today tab shows today's AI use per provider ("reported" vs "≈ estimated" tokens).
  - With no Ollama and no key, Kiritan still starts and says honestly that no AI can answer.
- **Done by you:** committed Steps 3, 4 and 5 (`cd81f6e`, `7d8c0f9`, `41af5f9`); you authorized the Step 2 commit and the Step 4 final-checks commit (`ffa1c13`).
- **Step 6 (release check):**
  - 7 release drills, plus 3 bugs found and fixed:
    - with no Ollama and no key, Kiritan didn't start at all;
    - the Commit coach hid its `.env` warning when no AI could answer;
    - the window promised "I'll review it" when no AI could.
  - The README still described the old "Groq first" routing (fixed).
- **Final check (on the final code):**
  - 353 unit tests: 352 pass, 0 fail, 1 skipped.
  - 10 window suites, 175 checks: all pass.
  - Real VS Code: 8/8.
  - Real database: 8/8.
- **What was hard:** proving a negative ("nothing reached Groq") so the test can't pass for the wrong reason.
- **QA concepts you practiced (your own answers in the reviews):**
  - **False positives:** a test that passes on its own timeout proves nothing (the bridge test).
  - **Negative testing + positive controls:** show the check *can* fail before trusting a pass.
  - **Mutation testing:** break the fix on purpose; the test must turn red.
  - **Characterization tests:** pin today's behavior before moving code (found the split `<think>` leak).
  - **Telemetry integrity:** "not reported" is not 0. A fake zero is a lie in your data.
  - **Look at the real screen:** fix 3 was invisible to every automated check and obvious in one screenshot.
- **Next:**
  1. Review Step 6, then commit it and tag `m1` (commands in the report).
  2. Change the `kiritan_checker` password (Kiritan warns at every start until you do).
  3. Back to learning: Lesson 01 (`print` → `console.log`), then the shop API.
- **Practice task (10 min):** open `mentor/tests/m1-drills.test.js`, pick one drill, and find the line that would catch a privacy bug. Then say what you'd break in the code to prove that line works (that's a mutation test).
