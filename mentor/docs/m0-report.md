# M0 "Foundation & Safety": report

**When:** 2026-11-28 (one long day). **Plan:** [m0-plan.md](m0-plan.md), design v2 + adjustments A–D. **Security overview:** [security.md](security.md). **Test numbers:** [m0-baseline.md](m0-baseline.md).

## Why M0 existed

Before M0, Kiritan sent your code (with any keys in it) to the AI, ran your lesson files and her own code directly on your laptop, called AI-written test results "proof", and kept logs anyone could edit unnoticed. The project wasn't even in Git. M0 fixed the foundation before any new features (M1+).

## What was built, step by step

| Step | What | Commits (yours) |
|---|---|---|
| 0 | Measured baseline; `.gitignore` / `.gitattributes`; `privacy.js`; the staged-file secret scan + pre-commit hook | in `6eab847` |
| 1 | **Your** `git init` + first commit; the hook switched on | `6eab847`, `e060ed7` |
| 2 | Secrets never leave the machine: placeholders in every AI request, blocked placeholder proposals + "Move it to .env", scrubbed logs, 🔑 warnings; UTF-16 in the scanner | `f77d1ba`, `81ceb41`, `c5374f3` |
| 3 | Tamper-evident audit log: HMAC chain, key + anchor behind ACLs, crash tolerance, never re-anchoring, rotation, retention, cross-process lock, witness | `9ec2f61`, `ce73696`, `90f491b` |
| 4 | Sandbox T1 built and attacked: permission model, preload, copy by content, limits, 14-check self-test | `2970e57`, `aa72220` |
| 5 | Sandbox switched on (tag `pre-sandbox` = `aa72220`): every code run goes through it, with no fallback; honest labels; blocked actions fail proposals | `421cb4c`, `e912bf6`, `b01fb07` |
| 6 | Optional T2: firewall rules for the sandbox's own `node.exe` (**you approved the UAC prompt**); measured what it blocks | to commit |
| 7 | Audited 90-day log retention; [security.md](security.md); this report; final full check | to commit, then **you tag `m0`** |

## Tests: before and after

| Layer | Before M0 | After M0 |
|---|---|---|
| Unit tests | 173 (172 pass, 1 skipped) | **255 (254 pass, 0 fail, 1 skipped)**; many now run real sandboxed processes |
| Window suites | 7 suites, 116 checks | **9 suites, 150 checks** (new: audit, sandbox; code +11; the sandbox suite was rerun separately after a test-only fix) |
| Real VS Code | 8 checks | 8 checks |
| Real database | 8 tests | 8 tests |

The skipped unit test is the real-database test, which runs separately with credentials (8/8).

## What we found (the ten most important findings)

Each one is written up in [m0-plan.md](m0-plan.md) under its step.

1. **Sandboxed code could stop Kiritan.** Node's permission model doesn't block signals to other processes. *Measured*, then guarded in the preload.
2. **A "minimal" environment leaked your user name.** Windows (libuv) copies 11 system variables. The self-test caught it and **failed closed**.
3. **A file reached through a junction looks normal** to the usual check. Only `realpath` shows the truth.
4. **A secret hidden in the code part of a request was visible in the question part.** A test found it; now one value is hidden everywhere in a request.
5. **The firewall (T2) blocks the internet but not localhost, and not DNS through Windows.** *Measured*, not assumed.
6. **A memory watchdog that polls once a second let a fast bomb reach 2.7 GB.** That's "best effort" in numbers.
7. **A Step 3 race (the audit lock) only showed under Step 5's extra load:** Windows "delete pending". Fixed, then stress-tested (12/12 in parallel).
8. **My own files would have blocked your commits, three times** (test text that looked like secrets). The scanner and the Commit coach caught them.
9. **A VS Code test failed because of a stale tab of a deleted file,** not Kiritan. "Reload VS Code" only hid it; a fresh folder per run fixed it.
10. **A test hung 25 minutes instead of failing.** Every wait got a time limit.

## Mistakes I made, and how they were caught

- I wrote test counts before running the tests: once in Step 0 (corrected before reporting), and once in Step 7 (`security.md`; it then measured correctly).
- My first attack test reported "ALLOWED" for attacks that never ran. A rerun in CommonJS really ran them.
- Shell edits with quoting mistakes (`$L` written literally): fixed with the editing tool, as CLAUDE.md says.
- My Step 2 explanation of the VS Code failure (just "reload") was wrong, and was corrected in Step 3.

## What M0 does NOT give you

This is the short version; the full list is in [security.md](security.md).
- No protection against **malware running as you**.
- **No real security boundary:** T1/T2 is a seat belt, and T3 is planned.
- Localhost and DNS stay open, even with T2.
- Results are "reported by the sandboxed run", not verified.
- **AI-generated Python is never run** until T3 exists.

## Next

1. **You:** commit Steps 6–7, then tag `m0` (done: the annotated tag `m0` points to `d087505`).
2. **Then M1:** providers, privacy routing and reliability, from the Kiritan 2.0 roadmap and your M1 requirements (not from PLAN.md). Schemas and the visible "Why" moved to a later milestone. Plan: [m1-plan.md](m1-plan.md). T3 research and a trusted test harness stay planned follow-ups.
3. **Your learning track:** back to the JavaScript lessons (`hello.js` still has `print`), then the shop API project.
