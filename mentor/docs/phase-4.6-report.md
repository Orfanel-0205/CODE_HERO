# Phase 4.6 Report: Senior Build Partner

**Dates:** 2026-11-13 to 2026-11-19 · **Status:** built and tested. SQL checks are waiting for your one-time database setup.
**New dependency:** `pg` 8.23.1 (the standard PostgreSQL library for Node, MIT, 0 vulnerabilities, pinned) · **Other downloads:** none

## Why this phase happened

You said Kiritan *"suggests how to code it, but something's missing"*, and asked for a senior pair coder that plans with file trees, writes the code, sets up a database (PostgreSQL), comments live on your work, teaches you the technical names, and makes you faster.

Your activity log showed two real bugs first, both fixed at the start of this phase:
1. **Groq wrote working code for your shopping API, and Learning Mode hid it.** Hints-first now applies to `lessons/` only (`codeLimitFor`).
2. **Code with me refused your backend**, because it lives outside CODE_HERO. It now works in the folder open in VS Code, and only VS Code applies those changes (`needsEditor`).

## What was built

| # | Part | Result |
|---|---|---|
| 1 | **Live comments** (`live.js`) | The acorn parser names about 45 constructs, each with a plain-English meaning:<br>• functions, async/await, destructuring, loops, conditions, classes<br>• Express apps, routes, middleware, `req.body`/`params`/`query`, status codes, `res.json`<br>• connection pools, parameterized SQL, environment variables<br>**SQL glued from strings is flagged as SQL injection.** The first look gives a summary, then only new things are announced; editing other lines doesn't repeat them, half-typed code is skipped, and a big paste gets at most 4 comments (warnings first). Shown in Kiritan's Live feed (hover for the meaning, click to explain) and as faint end-of-line text in VS Code (fades after 2 minutes; setting `kiritan.liveComments`). |
| 2 | **PostgreSQL checks** (`db.js`) | Connects only to `kiritan_sandbox` as `kiritan_checker` (least privilege). Every check runs in **one transaction that is always rolled back**, and the SQL's own `BEGIN`/`COMMIT` lines are removed first. There's a time limit, earlier migrations run first, errors give the file and line, the password is never shown, and connection errors come with a next step. |
| 3 | **Project planner** (`planner.js`) | Your idea becomes summary, stack, file tree, schema, endpoints and 4–8 steps (Node + Express + PostgreSQL by default for backends). The schema is run in PostgreSQL before you see it, and without the database it honestly says "not checked". **Start building** saves `PLAN.md` as a proposal and opens Pair mode with the steps. Inside your own VS Code project, it plans *inside* that project. |
| 3 | **Build steps** (`cowork.js`) | **🏗 Build this step** writes up to 8 files across folders, with **teaching notes** per file, **packages** to install and **how to try it**. Checks: JS syntax, valid JSON, SQL migrations in PostgreSQL. Same Accept / Reject / Undo and stale protection as Code with me. Paths are only inside the project folder, never secret files. |
| 4 | **Git coach** (`gitcoach.js`) | **Read-only Git** (other commands are refused in code). Finds `.env` files that would be committed, 7 kinds of secrets in your changes (shown by file and line only) and an un-ignored `node_modules`. **Secrets are removed from the diff before it reaches the AI.** Suggests a Conventional Commits message and gives the exact `git add` / `git commit` commands, with no commit command while there's a danger warning. Missing `.gitignore` lines become a proposal; with no repository yet, it explains `git init`. A gentle commit reminder after you accept a change (at most every 10 min). |
| — | **Window + voice** | ✍ Code row with 🏗 Plan a project and 📝 Commit coach. Live feed, plan card, Commit coach card, file tree and database in Pair mode, notes, packages and "Try it" on proposals, 🐘 status in the Today tab. Voice: "build this step", "commit coach". |
| — | **VS Code extension v0.4.0** | Live comments as end-of-line text, plus *Plan a project* and *Commit coach* commands. Installed. VS Code reloads to run it. |
| — | **Benchmark** | Results are now saved after every run (the first Groq report was lost when the run was cut off). The real Groq numbers were recovered from the log: [2026-11-13-groq-benchmark.md](../bench/results/2026-11-13-groq-benchmark.md). |

## Tests that passed

- **`npm test`: 172 tests, 171 pass and 1 skipped.** The skipped one is the real-PostgreSQL test, which waits for your setup. New:
  - **Live comments (8):** an Express + PostgreSQL API is named correctly; SQL injection is flagged and parameterized SQL isn't; lesson-style constructs; every name has a meaning; half-typed code is skipped; only new things after the first look; big pastes are summarized.
  - **SQL checker (7):** always ROLLBACK (even after an error); file and line of errors; BEGIN/COMMIT removed while line numbers still match your file; password hidden; `.env` reading; friendly errors.
  - **Planner (7):** plan parsing (tree paths, SQL, endpoints, steps with files); plan → checked → Start building → `PLAN.md` + Pair mode; build step (3 files in folders, notes, packages, `001` run before `002`, files written only on Accept); schema error with line; honest "not checked"; planning inside your outside project; a too-short idea is refused.
  - **Git coach (7), on real temporary repositories:** secrets found and redacted; write commands refused; status parsing; no repository → explanation + `.gitignore` proposal, nothing written; a leaked key and `.env` → danger warnings, no commit command, and **the AI never saw the key**; a clean change → message + exact commands; commit reminder rate limit.
  - Plus the Learning Mode scope fix (3), Code with me outside CODE_HERO (1), build-step parsing (1) and the token-limit fit (1).
- **Window tests: 8/8 suites.** New **Build 21/21**: live comments over the real bridge, plan card, Start building, `PLAN.md` on disk, build step with notes and packages, files on disk, Commit coach. Also Stop, Teach, real-AI smoke, Voice, Cloud and Code, plus **real VS Code 8/8**.
- **Screenshots checked** for the Live feed, plan card, build proposal and Commit coach.

## Bugs found during this phase

| Bug | Found by | Fixed |
|---|---|---|
| **Learning Mode hid Groq's code for your own project** | Your activity log | ✓ Lessons only, with 3 regression tests |
| **Code with me refused projects outside CODE_HERO**, and a new file there could have landed inside CODE_HERO | Your log + code review | ✓ Through VS Code only. Paths resolve next to your file. Test added. |
| Groq's 8,000 tokens/minute limit could make it refuse big reviews | Real limits from Groq's headers | ✓ `fitMaxTokens` sizes every request to fit |
| The benchmark lost its report when the run was cut off | Exit code 4 | ✓ Saves after every run. Report recovered from the log. |
| Stripping `BEGIN`/`COMMIT` shifted error line numbers | Unit test | ✓ Removed lines become empty lines |
| Box-drawing file trees (`├──`) came out empty | Quick check | ✓ The indent size is learned from the tree |
| A route's inline `async` callback was announced separately (noise) | Unit test | ✓ The route label says "(async)" instead |
| `res.status(400).json(...)` wasn't recognized as a JSON response | Unit test | ✓ Follows the chain back to `res` |
| The SQL warning read `("INSERT)` | Screenshot | ✓ |
| `PLAN.md` was labeled "Not a JavaScript file, so I couldn't check it" | Screenshot | ✓ "A text file: there's nothing to run" |
| White scrollbars in diffs and command boxes | Screenshot | ✓ Dark scrollbars |
| The build window test handed Accept to VS Code (the test's own context made Kiritan think VS Code was connected) | Window test | ✓ The test uses two launches: bridge on for live comments, off for the rest |
| `echo .env >> .gitignore` writes **UTF-16** in Windows PowerShell 5.1, and Git silently ignores the file | Code review | ✓ The Git coach proposes the `.gitignore` change instead |

## Acceptance criteria

| # | Criterion | Status |
|---|---|---|
| 1 | Live comments name what you wrote within ~2 s, each with a meaning, with a summary for big pastes and an SQL injection warning | ✅ unit + window tests (the 2 s comes from VS Code's existing pause detection) |
| 2 | Every migration runs in a rolled-back transaction, errors point at the line, the password is never shown | ✅ with a fake client. ⏳ real PostgreSQL after your setup (`MENTOR_TEST_DATABASE_URL` test) |
| 3 | Plan → file tree, schema (checked), endpoints, steps → `PLAN.md` + Pair → build step with notes and packages | ✅ unit + window tests |
| 4 | Git coach: read-only, secrets found and redacted, message + exact commands, no commit while unsafe | ✅ unit tests on real repositories + window test |
| 5 | Nothing changes without Accept; all old tests still pass | ✅ 171/171 + 8 window suites |

## Honest limits

- **SQL checks are off until you do the 3-minute setup** (README → PostgreSQL). Until then, plans and migrations say "not checked", never a fake ✓.
- **Build steps don't install packages or run your server.** Installing packages means downloading code, so you run `npm install` yourself. Project code is syntax-checked but not run automatically. Test each step with the "Try it" command.
- Live comments name what the code **is**, not whether its logic is right. That's still your job, and the tests'.
- **VS Code's end-of-line live comments and the new commands are untested inside real VS Code** until it reloads with v0.4.0. The bridge side is tested.
- Groq's free limit (8,000 tokens/minute) means about 1–2 build steps per minute. When it's reached, the laptop model writes the step, more slowly.
