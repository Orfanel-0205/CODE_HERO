# Kiritan security (after M0 "Foundation & Safety")

What Kiritan protects, how, and, just as important, what it does **not** protect. Every claim here was tested or measured on the learner's laptop (Windows 11 Home, Node 24.16, 2026-11-28). The step-by-step evidence is in [m0-plan.md](m0-plan.md) and [m0-baseline.md](m0-baseline.md).

## Words used precisely

| Word | Meaning |
|---|---|
| **Prevention** | Stops the bad thing from happening |
| **Detection** | Notices that it happened |
| **Mitigation** | Makes the damage smaller when prevention fails |
| **Fail closed** | If a protection can't be set up, the risky action doesn't happen at all |

Node's permission model is a **seat belt** (Node's own word): it stops accidents by trusted code, and malicious code may get around it. Nothing in M0 is called a "secure sandbox" or "isolation". Only an OS-level mechanism (tier T3, not built yet) would be a security boundary. Sandboxed results are **"reported by the sandboxed run"**, never "verified".

## What is worth protecting

1. **Your secrets:** the Groq key and the database password in `mentor/.env`, plus any key you paste into code or chat.
2. **Your files and your laptop,** against code that Kiritan *runs*: your lesson files, exercise tests, her own suggested code, and tests the AI wrote.
3. **Your privacy toward AI providers:** what leaves the laptop in an AI request.
4. **The record of what happened:** whether a log was changed afterwards.

## Who or what could go wrong (threat model)

| Case | Likely? | M0's answer |
|---|---|---|
| **AI-generated code with a bug** (deletes files, loops forever, eats memory, calls the network) | The most likely case | Sandbox: prevention + mitigation; self-test: fail closed |
| **A secret ends up in an AI request, a log or a commit** | Likely (it happened once in this project) | Placeholders, scrubbing, the commit scanner: prevention + mitigation |
| **Another Windows account** reads the audit key or opens sandbox folders | Possible: this laptop has other local accounts with access to `%TEMP%` | ACLs (you + SYSTEM only): prevention |
| **A program running as you (malware)** | Unlikely, but serious | **Not prevented.** It can read your files and the audit key. A committed witness detects rewritten audit history. |
| **Deliberately malicious code that tries to escape the sandbox** | Unlikely for a learner | **Not prevented by T1/T2.** Needs T3 (AppContainer + Job Object). AI-generated Python is never run until then. |

## Every protection, labeled

| Protection | Type | What it does | Known limits |
|---|---|---|---|
| **Commit scanner** (`npm run secrets:scan`, `.githooks/pre-commit`) | Prevention (of accidental commits) | Checks the **staged** files (UTF-8 and UTF-16) and stops a commit with a secret; lists files it couldn't read; fails closed if it can't run | Patterns can miss formats; `git commit --no-verify` skips it; a new clone needs `git config core.hooksPath .githooks` |
| **Placeholders in AI requests** (`privacy.protectMessages` in `core.askAI`) | Prevention | Keys and passwords become `⟦REDACTED:rule#n⟧` before Groq **or** Ollama sees them; a value found anywhere in a request is hidden everywhere in it | A password that appears **only** in a plain sentence isn't recognized; images (Look) can't be redacted, so screen text never goes to the cloud |
| **Blocked placeholder proposals** + 🔑 Move it to .env | Prevention | A proposal containing a placeholder can't be accepted anywhere; the safe way out writes `process.env.NAME` and `.env.example`. Kiritan never writes `.env` | None known |
| **Known secrets from `mentor/.env`** | Prevention + mitigation | Their exact values are hidden everywhere, whatever their format | Only values of key-like names and URL passwords |
| **Scrubbed logs, `errors.log`, popups, `teaching.json`, provider errors** | Mitigation | Secrets hidden before anything is saved; home folder written as `~` (not in `teaching.json`, which needs real paths) | Pattern-based, like the placeholders |
| **🔑 Warnings** (live comments, reviews) | Detection | A hard-coded key in your code is named by line, never by value | Patterns |
| **Audit log** (`audit.js`) | **Detection** (not prevention) | HMAC-chained records; a key and an anchor outside the logs; edits, insertions, deletions, a cut-off end, replaced or removed files show as a **red line**; it never re-anchors by itself | A key holder (a program running as you) can re-sign everything. The committed witness (`npm run audit:anchor`) protects history before its last line. Deleting logs + key + anchor looks like a fresh start |
| **Audited log retention** | Detection + fail closed | Daily logs older than 90 days and audit files older than 12 months are deleted only after the deletion is recorded; with a broken audit log, nothing is deleted | — |
| **ACLs** on `%APPDATA%\CODE_HERO\audit-secure` and `%LOCALAPPDATA%\CODE_HERO\sandbox` | Prevention (against other accounts) | Only you + SYSTEM; checked at every start; the sandbox folder is recreated if widened | Doesn't stop programs running as you; admins can take ownership |
| **Sandbox T1** (`sandbox.js`): Node `--permission` | Prevention (seat belt) | Fresh folder per run; reads only that folder, writes only `work/`; no programs, workers, addons, `process.binding` | Not a security boundary; unknown bugs may exist |
| `sandbox/no-network.cjs` | **Accident prevention** | Blocks network modules (`require` + `import`), `fetch`, debugging, signals to other processes, extra module hooks | 23 bypass attempts were blocked; unknown ones may exist |
| Copy by content + junction refusal | Prevention | `realpath` + `lstat` + file-ID checks; never `.env` or keys; nothing copied back | Narrows time-of-check/time-of-use, can't close it |
| Minimal environment | Mitigation | No keys; neutral `USERNAME`/home | `os.userInfo()` still shows your user name |
| Timeout, 1 MB output cap, heap limit, memory watchdog | Mitigation | Stops loops, floods, heap bombs; the watchdog stops Buffer bombs | The watchdog polls every second: a fast bomb reached **2.7 GB** first; no CPU or process limits |
| **Sandbox self-test** (14 checks, 17 with T2) | **Fail closed** | If anything forbidden works, **nothing runs**: no fallback; a red line says why | — |
| **Sandbox T2** (optional): firewall rules for the sandbox's own `node.exe` | Prevention (OS level, outbound internet) | Measured: TCP to the internet **blocked**; direct DNS **blocked** | Measured: **localhost is not blocked**, and **DNS through Windows is not blocked** (see limitations 12–13) |
| **Honest labels** (adjustment A) | Mitigation (of false confidence) | Every run says "reported by the sandboxed run"; tests the AI wrote never prove anything; only hand-written lesson tests may say "it works" | A trusted test harness is a follow-up |
| `LOCAL_ONLY_KINDS` (from Phase 4.5) | Prevention | Screen text (Look, screen watch) never goes to the cloud | — |

## What is NOT protected

- **A program running as you** (malware, a hostile VS Code extension) can read your files, `mentor/.env` and the audit key, and can change logs. The audit detects only what a witness covers.
- **A determined attacker's code** may escape the T1/T2 sandbox. That's why AI-generated **Python is never run** (there's no permission model for Python), and why T3 comes before any such feature.
- **Your username and PC name** (`os.userInfo()`, `os.hostname()`) are visible to sandboxed code. Your home path can reach the AI inside terminal output or error text, because replacing it would silently change real paths in proposals.
- **Local services** (Ollama, VOICEVOX, PostgreSQL, Kiritan's token-protected bridge) are reachable from sandboxed code that gets past the JavaScript network block, even with T2.
- **Anything you type into an AI request on purpose,** like a password in a plain sentence: patterns can't recognize it.
- **CPU time, and memory spikes under a second.**

## Windows-specific limitations

1. **Junctions** can be created without admin. Copying into a fresh folder handles them; same-user malware swapping files during the copy remains possible.
2. **Node's permission model** is a seat belt; documented bypasses include `process._debugProcess` and existing file descriptors. It doesn't stop signals to other processes (the preload guards them).
3. **The network isn't restricted** by Node 24. The preload prevents accidents only.
4. **No real memory or process-count limit** without Job Objects (T3). `--max-old-space-size` limits the V8 heap only; the watchdog let a fast bomb reach 2.7 GB.
5. **Windows 11 Home**: no Windows Sandbox, no Hyper-V; WSL2 is possible but heavy.
6. **ACLs** stop other accounts, not programs running as you.
7. **Defender** may slow or lock temp files (cleanup retries, leftovers cleaned after an hour).
8. **The T2 copy of `node.exe`** is re-copied after Node updates (recorded in the audit log); an admin can delete the firewall rules (the self-test then fails closed).
9. **PowerShell 5.1** writes UTF-16 with `>>`, so never use it for `.gitignore` or config files. The commit scanner reads UTF-16.
10. **PowerShell variable names ignore case** (`$p` overwrites `$P`).
11. **libuv copies 11 system variables** into a child's environment when they're missing, so the sandbox sets them itself with neutral values.
12. **Windows Firewall doesn't filter localhost** (measured: the blocked copy still connected to 127.0.0.1).
13. **DNS lookups go through a Windows service** (svchost), not the program, so a per-program rule doesn't stop them (measured: resolved). A DNS-based leak is possible in theory.
14. **The audit lock**: creating a file while another process deletes the same name gives "access denied" ("delete pending"); handled as "busy".
15. **netsh field names are English** on this laptop; on another Windows language the T2 check can't read the rules and fails closed.

## Check it yourself

| Command (PowerShell, from CODE_HERO) | What it shows |
|---|---|
| `npm.cmd --prefix mentor run secrets:scan` | Secrets in the staged files |
| `npm.cmd --prefix mentor run audit:verify` | The audit chain (exit 0 / 1 / 2) |
| `npm.cmd --prefix mentor run sandbox:firewall` | T2 status (copy, firewall, rules) |
| `npm.cmd --prefix mentor run sandbox:firewall -- measure` | What the firewall really blocks right now |
| `npm.cmd --prefix mentor test` | 255 automated tests, including real sandboxed processes |
| The **Today** tab | 🔒 sandbox self-test, 🛡 audit check (red when something's wrong) |

## Follow-ups (not in M0)

- **T3**: an AppContainer + Job Object helper (built with the csc.exe that ships with Windows): a real boundary, CPU/memory/process limits, no network. It's required before AI-generated Python is ever run.
- **A trusted test harness**: results collected outside the process that runs the code under test.
- A plain-sentence secret check that asks before sending (a confirm dialog), instead of more patterns.
