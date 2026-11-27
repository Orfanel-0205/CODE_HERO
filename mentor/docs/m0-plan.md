# M0 "Foundation & Safety": Approved Plan and Implementation Checklist

**Status:** design v2 approved 2026-11-28 with adjustments A–D. **Step 0 done**; Step 1 is the learner's.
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

### Step 1: The learner's first commit
- [ ] `git init -b main` → `git status --short --ignored` → `git check-ignore -v mentor/.env`
- [ ] `git add .` → `npm --prefix mentor run secrets:scan` (must exit 0) → `git diff --cached --stat`
- [ ] `git commit -m "chore: initial commit of CODE_HERO workspace and Kiritan"`
- [ ] `git config core.hooksPath .githooks` (every future commit gets scanned)

### Step 2: Secrets never leave the machine
- [ ] Every AI request (all providers) uses **one-way placeholders** (`⟦REDACTED:rule#n⟧`). No lookup table is kept.
- [ ] Prompt rule: placeholders are hidden secrets; never copy them; use `process.env.NAME` + `.env.example`
- [ ] **No automatic restoration of real secrets.** A proposal containing a placeholder is **blocked** (Accept disabled); "Move it to .env" offered instead; the learner types the real value into `.env`
- [ ] Hard-coded secret detection → warnings in live comments and reviews
- [ ] Diffs in Kiritan's window mask secret-looking text
- [ ] Redaction before writing: `writeLog`, `appendActivity`, `recordEvent`, `teaching.json` free text, `errors.log`, error popups, provider error text, the Git coach (switch to `privacy.js`); home path → `~`
- [ ] Known exact secrets from `mentor/.env` registered at startup
- [ ] Tests: planted secrets of every type absent from fake Groq/Ollama request bodies, logs, `errors.log`; placeholder proposals can't be accepted

### Step 3: Audit log (detection, not prevention)
- [ ] `audit.js`: JSON Lines, only `record()` / `verify()`, **HMAC-SHA256** chain (`prev` + `mac`)
- [ ] **Safe key initialization:** a 32-byte key from `crypto.randomBytes`, created **once** with exclusive create (`wx`) so two processes can't race. If the key file exists but is unreadable or wrong-sized → **don't** silently make a new one (that would hide history): mark the audit **unverifiable** and show it.
- [ ] **Restrictive Windows ACLs** on the key and the anchor (`%APPDATA%\CODE_HERO\`): `icacls` removes inherited permissions and grants only the current user and SYSTEM. Kiritan **checks** the ACL at startup and warns if it was widened. Limitation: same-user programs can still read them.
- [ ] **Anchor** (`{segment, seq, mac}`) updated after each record with write-temp-then-rename
- [ ] **Crash between the log write and the anchor update:** the log may be **one record ahead** of the anchor. Verification accepts exactly that case (anchor = the previous record, and the extra record's chain checks out) and then updates the anchor, recording that it did. Any other mismatch is a failure.
- [ ] **Never re-anchor automatically after a failed verification.** The anchor stays as it was until the learner explicitly accepts a reset (a recorded `audit.reset` event explaining why).
- [ ] **Visible failures:** a red line in the Today tab (*"🛡 Audit check FAILED: line 214 was changed"*), a status message at startup, and `npm run audit:verify` exit code 1. Never hidden in a log only.
- [ ] Rotation at 5 MB (`rotate.close` / `rotate.open`, a MAC-protected manifest with each segment's SHA-256)
- [ ] Retention: audit 12 months (prune = a `retention.pruned` record + a manifest tombstone, **then** delete); daily `.md` logs 90 days (audited)
- [ ] Concurrency: an in-process write queue + a cross-process lock file (exclusive create, stale-lock detection, recorded)
- [ ] Incomplete writes: one write + `fsync` per record; a partial last line is quarantined, the segment is cut back to the last good line, and `chain.repaired` is recorded
- [ ] Optional external witness: `npm run audit:anchor` writes the head into a Git-tracked file the learner commits
- [ ] Tests: an edit, insertion or deletion in the middle, a cut-off end, whole-file replacement, a rotation break, an unrecorded prune, a crash between writes, concurrency, a partial line, ACL check

### Step 4: Sandbox T1 (prevention against accidents, mitigation, fail closed): built but not switched on yet
- [ ] `sandbox.js`: a **fresh temp folder per run**; approved files copied **by content** (`lstat` must be a regular file; `realpath` must stay inside the approved source folder; allowed type and size); nothing copied back
- [ ] `node --permission` with read and write **only** for that folder; `--max-old-space-size` (a heap limit only); `--require no-network.cjs`; a minimal environment; `NODE_OPTIONS` cleared; `execFile` without a shell; a timeout; a 1 MB output cap
- [ ] `no-network.cjs` = **accident prevention only**, never called network isolation; it also removes `process._debugProcess` and blocks `http2` and TLS sockets
- [ ] Memory watchdog (best effort, 1 s polling, 512 MB) documented as incomplete
- [ ] **One sandbox process per test file** (`--test-isolation=none` inside it)
- [ ] Startup self-test (write outside, start a program, a worker, the network, `_debugProcess`). Anything allowed → sandbox unavailable → **fail closed**, for AI code **and** the learner's lesson code
- [ ] Negative tests for every item above + a junction in the source folder refused + a parent environment secret invisible + a memory bomb + an infinite loop + a fake old Node failing closed

### Step 5: Switch on the sandbox (tag `pre-sandbox` first)
- [ ] `runSnippet`, `runNodeTests`, `verifyFile` (lesson runs), `runExerciseTests` → `sandbox.js`
- [ ] **Test-result integrity (adjustment A):**
  - Results from a sandboxed run are labeled **"reported by the sandboxed run"**, never "verified"
  - **AI-generated code is never called verified or proven just because its own tests (or tests it ran inside the same process) report success.** The `proves` / "it works" path requires hand-written exercise tests, and even then the label says *sandbox-reported*
  - A separate **trusted test harness** (results collected outside the process running the code under test) stays a **follow-up milestone**
- [ ] Denials in the output → *"⚠ blocked: it tried to write outside its sandbox"*; an AI proposal with denials fails its checks
- [ ] Today tab: *"🔒 Sandbox: self-test passed (seat belt, not a security boundary)"* and the audit line
- [ ] Full baseline rerun + screenshots

### Step 6 (optional, needs the learner's UAC approval): T2 firewall
- [ ] A copy of `node.exe` in `mentor/sandbox/bin/` (version-checked and re-copied when Node updates, audited)
- [ ] An outbound block rule for that path only (the learner approves the UAC prompt)
- [ ] Measure: outbound internet blocked? **localhost** blocked? (expected: not filtered; document the measured result)
- [ ] The self-test checks the rule still exists

### Step 7: Retention, documentation, final verification
- [ ] Daily `.md` log retention (90 days, audited)
- [ ] `docs/security.md`: the threat model, each protection labeled prevention / detection / mitigation / fail closed, **every Windows limitation below**, what isn't protected
- [ ] `docs/m0-report.md`, README security section, CLAUDE.md, PROGRESS.md
- [ ] Full baseline rerun → the learner tags `m0`

## Python rule (adjustment C)
- **AI-generated Python code is never executed** until T3 (AppContainer + Job Object) or another **tested** OS-level isolation exists. Python has no equivalent of Node's permission model.
- Python learning and code generation may proceed **without execution**: syntax checks with Python's own parser are allowed only if they don't execute the code (to be designed in M6), plus reading, explaining and reviewing.
- T3 research is a prerequisite milestone before M6's execution features.

## Windows-specific limitations (keep in every security doc)
1. **Junctions** can be created without admin. Handled by copying into a fresh folder instead of granting access to real folders; same-user malware swapping files during copying remains possible (time-of-check / time-of-use).
2. **Node's permission model** is a seat belt; documented bypasses include `process._debugProcess` and existing file descriptors; unknown bugs may exist.
3. **The network isn't restricted** by Node 24; the preload prevents accidents only; T2 (the firewall) may not cover localhost.
4. **No real memory or process-count limit** without Job Objects (T3); `--max-old-space-size` limits the V8 heap only (a 1 GB Buffer test went through a 64 MB limit).
5. **Windows 11 Home**: no Windows Sandbox and no Hyper-V; WSL2 is possible but heavy.
6. **The ACLs on the key and anchor** stop other users, not programs running as you.
7. **Defender** may slow or lock temp files (cleanup retries).
8. **The T2 copy of `node.exe`** must be re-copied after Node updates; an admin can delete the firewall rule.
9. **PowerShell 5.1** writes UTF-16 with `>>`, so never use it for `.gitignore` or config files.
10. **PowerShell variable names ignore case** (`$p` overwrites `$P`): a bug seen while testing M0.
