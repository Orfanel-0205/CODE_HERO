# M2 "Live Context v2": Approved Plan and Implementation Checklist

**Status:** approved by the learner on 2026-11-29 (with three clarifications, below). Step 0 in progress. M2 starts from tag `m1` (`401db53`), whose code is byte-identical to the code that passed the final M1 baseline (code hash `b8e26a32…`, see [m1-baseline.md](m1-baseline.md)). Numbers for M2: [m2-baseline.md](m2-baseline.md).

**Goal:** Kiritan understands what you are working on **accurately**, uses **only the context the task needs**, and never compromises privacy to look smart. Not an autonomous-agent milestone: no automatic code changes, command execution or project-wide analysis.

**Workflow (same as M1):** one approved step at a time; each step ends with a report (changed files, tests, results, findings); wait for the learner's OK; the learner commits and tags.

## Hard constraints (from the learner, in force for all of M2)

1. **M1's privacy architecture stays intact.** Source code, file contents, paths, project structure, terminal output, screenshots/OCR text, selections, editor context, project information and anything unclassified stay on Ollama. Groq only gets a 🌐 general question with nothing attached that passes every M1 check. `askAI`'s last-mile checks stay authoritative. Never weaken content checks, redaction, routing, the network guard or the audit log. A provider's no-training promise never makes private context acceptable to send.
2. **You stay in control:** you can see what Kiritan knows, where it came from, how fresh it is, where a request goes, and exactly what goes with it. No silent context sharing. No unnecessary persistence.
3. **Same stack:** Windows 11, Electron 45, Node 24, ES modules, plain HTML/CSS/JS, the existing extension, providers, router, OCR, tests and security. No React, TypeScript or Python migration. No dependency without a clear reason. **$0.**
4. **Tests use fakes only** and the network guard. Never real API requests or quota.

## Words used precisely

| Word | Meaning |
|---|---|
| **Session** | One run of the VS Code extension in one VS Code window: a random 128-bit id made at activation. Reloading the window makes a new session |
| **seq** | A message number that only grows, **scoped to one session**. Never compared across sessions |
| **Active window** | The connected session that most recently **gained focus** (rules in "Sessions and windows") |
| **Live / stale** | Live = may be used now under the freshness rules. Stale = kept for display at most, never attached |
| **Bundle** | The exact set of context parts for one request (each with a source, label, reason and size) |
| **Frozen snapshot** | The bundle shown in the preview, kept as it was shown, so the send uses exactly that |

## The learner's decisions (2026-11-29)

| # | Decision |
|---|---|
| D1 | Without VS Code: use the last file **saved during the current session**, if it still exists; otherwise attach nothing. **Never newest-by-modification-time** (applied to every context path: questions, Debug, Run tests, Review, Teach/Pair) |
| D2 | Terminal context: only a **failed** run from the **same workspace** within **10 minutes**; visible in the inspector and removable per question (the same rule for Debug) |
| D3 | Exclusions are per question only (reset after each send, like 🌐) |
| D4 | The planner gets the project tree only with an explicit "use my open project" checkbox |
| D5 | Keep the lesson check for typed questions, but cache its result by content hash |
| D6 | Errors from long-running dev servers: optional; must not delay the essential release |
| Race tests | Deterministic out-of-order delivery: seq 42 before 41 (41 rejected, 42 stays), duplicates, newer updates, malformed values, session replacement. No timers or random delays. Sequence numbers are scoped to a session, and cross-window ordering is defined separately |
| Leftover folder | `lessons/phase-1-javascript/_e2e-vscode-mwzmll5b/` is confirmed disposable test output but is **not deleted**: under D1 it no longer influences any context |

**The learner's three clarifications (approval of the final plan):**
- **C1, legacy isolation:** once a protocol-2 window has connected, an old 0.4.0 extension never silently becomes the active context source, even after every protocol-2 window disconnects. Fail closed: legacy context is used again only after an explicit choice in the window ("use the older extension") or a restart of Kiritan.
- **C2, preview-to-send consistency:** the bundle shown in the preview is frozen. The send uses exactly that snapshot; a snapshot that is unknown or expired is refused and the preview is refreshed. Never silently attach context that was not shown. Deterministic tests required.
- **C3, cache boundaries:** only the lesson-check evidence for **typed questions** is cached, and it is labeled as cached. It never supports a claim that Debug, Review, Run tests or an explicit verification freshly passed. Those always run fresh.

**The learner's QA answer (why Debug never uses the cache):** a content hash proves the file is unchanged, not that the runtime environment, dependencies, environment variables, database state, external services or the failing condition are unchanged. A cached success can't prove a runtime problem was fixed.

## Audit summary (Phase 0, read-only, 2026-11-29)

### How context flows today
```
VS Code extension ─┬─ editor (2 s debounce; 300 ms on file switch) ─► POST /context ─┐
                   ├─ coding commands' output (only when they exit)  ─► POST /terminal ├─► bridge.js ─► core.js
                   └─ commands (ask, explain, review, fix, plan, ...)  ─► POST /command ─┘
core.js: this.editor (valid 30 min) · this.lastTerminal (one, global) · state.lastFile (memory) · newestFile() (tree scan)
  └─► each runner picks its own sources (the same fallback chain in 8 places) ─► prompts ─► askAI (M1: redaction,
      classification, routing; authoritative)
Screen/OCR: separate, local-only. Conversation: none (single-turn). Task context: the Teacher's state (teaching.json).
```

### Strengths kept
The extension's secret-file filter, command allowlist, output log and pause switch; event-driven updates with a fingerprint; the bridge's token, Host/Origin checks and size limit; core's type/size validation and CODE_HERO-only disk reads; honest unsaved-content facts in prompts; M1's single door; stale-proposal protection.

### Findings (P1–P17), and the step that fixes each
"Measured" = confirmed by running core.js in a throwaway probe; "read" = from the code.

| # | Finding | Where | Fixed in |
|---|---|---|---|
| P1 | The active editor survives VS Code closing (time-only check), with its selection (measured) | `core.activeEditor` | Step 1 |
| P2 | A file you're still on vanishes after 30 min without edits (measured) | same | Step 1 |
| P3 | Switching to `.env`, an untitled file or no editor sends nothing, so the old file stays (read) | `extension.sendContext` | Step 2 |
| P4 | No ordering: the last arrival wins (measured) | `sendContext`, `core.setEditorContext` | Steps 1 + 2 |
| P5 | Core doesn't re-check secret files or relative paths (measured: `.env` accepted with content) | `normalizeEditorContext` | Step 1 |
| P6 | A disk read trusted from editor metadata, bypassing the size limit (read) | `core.codeFor`, `needsReadableFile` | Step 1 |
| P7 | Terminal output from any project attached to every typed question for 10 min, even successful runs (measured) | `core.terminalFacts`, `runQuestion` | Steps 1 + 3 |
| P8 | Debug uses the last terminal error of any age, paired with the active file (measured) | `teaching.startDebug` | Steps 1 + 3 |
| P9 | "Newest file" picks a test leftover; `_e2e-*` isn't skipped (measured) | `core.newestFile` | Step 1 (D1) |
| P10 | The preview never says what's attached ("with your open file" even with no file) (measured) | `core.previewRoute`, `router.describeDestination` | Step 4 |
| P11 | No size budget (normal questions: 4,096-token context) (read; Ollama's overflow behavior unknown) | `askMessages`, `numberLines` | Step 3 |
| P12 | Every typed question runs the lesson check again (read) | `core.runQuestion` → `checkFile` | Step 3 (D5) |
| P13 | The planner adds the project tree automatically; the extension sends file content with "plan" that core drops (read) | `planner.existingProject`, `extension.planProject` | Steps 2 + 4 (D4) |
| P14 | Deleted files look normal (read) | `buildContext`, `onFileSaved` | Steps 1 + 2 |
| P15 | Two VS Code windows aren't told apart (read) | extension + core | Steps 1 + 2 |
| P16 | Duplicate parsing; screen watch and terminal can explain one error twice (read) | `setEditorContext` + `live.onEditor`; two signatures | Optional |
| P17 | Long-running commands never report (read) | `extension.onCommandEnd` | Optional (D6) |

## Target architecture

`mentor/workcontext.js`: one plain class owned by `Mentor` (`mentor.workContext`), **in memory only**, no dependencies. It replaces `mentor.editor`, `mentor.lastTerminal` and the 8 fallback chains. `activeEditor()` stays as a thin wrapper so callers move over gradually. M1's `askAI` checks are unchanged and stay the final authority.

### Data model (example paths)
```js
{
  sessions: Map("k3f9…" → {
    protocol: 2, lastSeq: 418, lastSeenAt, focusGainedAt, focused: false, extensionVersion: "0.5.0",
    workspace: { folders: ["C:\\Users\\<you>\\projects\\shop-api"] },
    editor: { state: "live",           // live | unshared | none | deleted
      file: "C:\\Users\\<you>\\projects\\shop-api\\src\\server.js", label: "shop-api/server.js",
      language: "javascript", dirty: true, exists: true, content: "…", contentHash: "9c1e…", bytes: 2311,
      cursor: { line: 14, character: 3 }, selection: { startLine: 12, endLine: 18, text: "…" },
      diagnostics: [{ line: 15, severity: "error", message: "Cannot find name 'db'.", source: "ts", code: "2304" }] },
  }),
  activeSession: "k3f9…",               // or null (fail closed)
  legacy: { seen: false, blockedSinceProtocol2: false, allowedByUser: false },
  terminal: [ { session: "k3f9…", workspaceFolder: "…\\shop-api", commandLine: "npm test", cwd: "…", exitCode: 1,
                output: "…(last 6,000 chars)", receivedAt, points: [{ file: "…\\src\\server.js", line: 15 }] } ],
                                        // at most 3 per session, removed after 10 minutes (= the D2 eligibility rule)
  lastSaved: { file: "…\\lessons\\…\\scores.js", at },   // this session only (D1)
  checkCache: Map(hash → { evidence, at }),              // typed questions only (C3), last 20, never on disk
  previews: Map(bundleId → frozen bundle),               // last 3 per window, expire after 10 minutes (C2)
}
```

### Sessions and windows (the protocol)
- **Identity:** each VS Code window runs its own extension host, so `activate()` runs once per window and makes a random 128-bit session id. (`vscode.env.sessionId` is not used: its behavior across windows wasn't verified.)
- **Every protocol-2 message:** `{ protocol: 2, session, seq, sentAt, ... }`. Heartbeats (`GET /health`, `/events`) carry the session in a header, so the connection is tracked per window.
- **seq (per session):** one counter for every state message (context, focus, terminal). Accepted only if the session id is well-formed, `seq` is a safe integer ≥ 1, and `seq` > the last one seen for that session. Duplicate or older: `200 { applied: false, reason: "stale" }`, ignored. Malformed (missing, 0, negative, fractional, a string, beyond the safe-integer range; a bad session id; an unknown protocol): `400`, nothing changes.
- **Session replacement:** a new id starts at seq 1 and is never compared with the old one. The old id coming back with a lower seq is rejected. Late messages from an old session update only that session's record, never the active context. Sessions silent for 60 s are removed (heartbeat every 20 s); at most 8 are tracked (least recently seen evicted).
- **Active window (cross-window ordering):** the extension reports focus (`onDidChangeWindowState`, plus the initial `window.state.focused`) as `{ type: "focus", focused, focusAt }`, where `focusAt` is its clock at the focus event (all windows share the machine's clock). **The active window is the connected session that most recently gained focus.** Losing focus does not clear it (clicking into Kiritan's own window takes focus from VS Code, and your context must stay). Windows are compared by focus-gained time, never by seq. `focusAt` must fall between 60 s before and 5 s after Kiritan's receive time, otherwise the receive time is used; ties go to the later arrival. **When the active window closes or disconnects, there is no active window** (fail closed, no automatic switch to another window) until a window reports focus. Only the active window's editor is used; terminal runs from every window are kept, tagged, and only those from the active window's workspace are eligible (D2).
- **Legacy 0.4.0 messages (no protocol field), C1:** accepted as one legacy session in arrival order only while no protocol-2 window has connected in this Kiritan run. After a protocol-2 window has connected, legacy messages are still received (the inspector says "an older extension is sending context") but never used, even when every protocol-2 window has disconnected, until you choose "use the older extension" in the window or restart Kiritan. Legacy support is removed in M3.

### Freshness rules
| Source | Usable while | Drops out when |
|---|---|---|
| Editor file | Its window is the active window, connected, and its last focus message named a shareable file | Unshared file or no editor; disconnect; a newer state; window replaced |
| Selection | Same file and lineage | A newer state without one |
| Problems | Same message as the content | With the editor |
| Last saved file (D1) | Saved in `lessons/` or `projects/` this session and still exists (checked when used) | Deleted or renamed; Kiritan restarted |
| Terminal run (D2) | Failed (exit ≠ 0), ≤ 10 min old, `cwd` inside the active window's workspace | Older (and then deleted from memory); another workspace; succeeded |

### What each task attaches (recipes)
| Task | Attaches | Never attaches |
|---|---|---|
| 🌐 General question | Nothing (M1 checks still run) | Everything |
| Typed question | The active window's file (windowed to fit); its selection; with no VS Code, the D1 file; a D2 terminal run; the cached lesson check (C3) | Newest-by-modification-time; other workspaces; successful runs |
| Explain | The selected code or function | Terminal |
| Review / Full review | The requested file + a **fresh** check | Terminal, cached checks |
| Debug | A D2 run + the file its error points to; re-checks always fresh | An unrelated active file; older runs; cached checks |
| Terminal auto-explain | That run + the file it points to | — |
| Code with me | Target file + its problems + tests | Terminal |
| Plan | The goal; the project tree only with the checkbox (D4) | File content (the extension stops sending it) |
| Git coach | The repo of: Pair root → the active window's file → the D1 file (shown on the card) | — |
| Teach / Pair | The active window's file → the D1 file | Newest-by-modification-time |
| Look / screen watch | Screen text (local-only, as today) | Editor, terminal |

**Size budgets:** context size − measured system prompt − answer tokens − 10%. Tokens estimated as characters ÷ 3.5 and checked against Ollama's reported prompt tokens on gemma3:4b in Step 3. Proposed caps to confirm by measurement: a window of about 300 file lines around the selection/cursor (with "lines … not shown" markers), selection 4,000 characters, terminal last 1,500 characters, 10 problems. Truncation is always marked.

### The lesson-check cache (D5, C3)
Key: a hash of the file path, content and check settings. Memory only, last 20 results. **Read only by typed questions**, whose evidence then says "cached result from 14:02, content unchanged". Review, Run tests, Debug (start and re-check) and any explicit verification always run fresh and never read the cache; a cached result never sets a "proven/verified/fixed" claim.

### Preview and send (C2)
The window shows a bundle (id, parts, labels, ages) and refreshes it when context changes. A send carries the id of the bundle on screen. Kiritan sends **exactly that frozen snapshot** (same parts, same content). An unknown or expired id (over 10 minutes, or after a restart) is refused: nothing is sent, the preview is refreshed, and the window says why. Exclusions (✕) apply to that one question. M1's destination rule (`allowCloud`) is unchanged.

### UI
The ask-box line stays one line and lists what goes with the question; a ▸ toggle shows chips (source, age, ✕), and the terminal chip is always visible when attached. The plan row gets "use my open project". The Code tab shows "not shared", "VS Code disconnected" and "deleted on disk". Checked at 460 px and 380 px with screenshots.

## Security and failure scenarios
| Scenario | M2 answer | Test |
|---|---|---|
| Stale context after switching | Focus messages + connection-tied freshness | Unit + real VS Code e2e |
| One workspace leaking into another | Terminal tagged by workspace; sessions; active window | Unit + bridge (R5–R9) |
| Terminal output with credentials | Redacted at `askAI` (unchanged); labels only in the inspector; never stored | Drill (marker scan) |
| Unsaved shown as saved | `dirty` + `contentHash`; "(unsaved)" label | Unit |
| Races during fast navigation | seq per session | R1–R4, R8 |
| Context on a 🌐 question | Empty bundle by construction **and** M1 checks | Mutation + drill |
| Malicious or malformed messages | Path rules, server-side secret-file rule, protocol check, unknown fields dropped | Bridge |
| Oversized context | Budgets, marked truncation | Unit + measured fit |
| Deleted files | `exists` flag, `noteDeleted` | Unit + e2e |
| Context in logs, crash reports, audit | Never stored; the audit adds only source **types** to `ai.request` | Drill (marker scan) |
| Preview vs request mismatch | Frozen snapshot (C2) + M1's destination rule | PF1–PF4 |
| Legacy extension taking over | C1 | L1–L3 |
| Remaining limit | A program running as you can read the bridge token and forge context (as documented since M0) | — |

## Testing strategy

**Deterministic race suite** (unit: direct calls in a fixed order with an injected clock; bridge: real HTTP, each request awaited before the next). No timers, no random delays.
| Test | Delivery | Expected |
|---|---|---|
| R1 | seq 42, then 41 | 41 rejected (`stale`); the active context stays 42 |
| R2 | 42 twice | Second rejected; processed once |
| R3 | 42, then 43 | 43 applied |
| R4 | Malformed seq: missing, `null`, 0, −1, 41.5, `"42"`, 2⁵³, a huge string | `400`; state unchanged |
| R5 | S1 at 10 active; S2 seq 1 gains focus; S1 seq 11; S1 seq 5 | Active = S2; S1's 11 updates only S1; S1's 5 rejected |
| R6 | Same session id with seq reset to 1 | Rejected |
| R7 | A gains (1000), B gains (2000), B delivered first | Active = B; A losing focus → B; B losing focus → still B |
| R8 | "Unshared" focus (42) before an older `.js` context (41) | Stays unshared |
| R9 | The active window disconnects | No active window; no fallback until a window reports focus |
| R10 | Malformed session id or unknown protocol | `400` |
Deliberate breaks: remove the seq comparison → R1 red; compare seq across sessions → R5 red; clear the active window on focus loss → R7 red.

**Preview freeze (C2):** PF1 a failed run arrives after the preview → the send has no terminal part. PF2 the file changes after the preview → the send has the shown content. PF3 an unknown or expired bundle id → nothing sent, preview refreshed. PF4 an excluded source is absent, and the exclusion resets for the next question. Deliberate break: re-assemble at send time → PF1 red.

**Legacy isolation (C1):** L1 legacy context is used while no protocol-2 window ever connected. L2 after a protocol-2 window connected and then disconnected, legacy context is not used. L3 it is used again only after the explicit choice or a restart. Deliberate break: allow legacy when no protocol-2 window is connected → L2 red.

**Cache boundaries (C3):** CB1 two typed questions on unchanged content → one run, the second labeled cached. CB2 Review, Run tests and Debug (start and re-check) always run fresh even with a cache entry. CB3 cached evidence never sets a proven/verified claim. Deliberate break: let Debug read the cache → CB2 red.

**Also:** `workcontext.test.js` (freshness, D1, D2, budgets, recipes, exclusion); bridge tests (`.env` via `/context`, relative paths, per-window heartbeats); `m2-drills.test.js` (M1 drill 3 again with every source filled: Groq gets zero context; Ollama down; a marker in every source searched for in `logs/`); extension `lib.test.js`; a window suite `context.e2e.mjs` (chips, exclusion, one line at 380 px); the real VS Code e2e (switching files, `.env`, closing VS Code). All M0/M1 suites and drills stay green; changed expectations are listed with reasons.

## Step checklist

### Step 0: Plan, baseline, characterization tests ✅ (2026-11-29, not committed; 369 unit, 10 suites / 175 checks, VS Code 8, DB 8)
- [x] Record this plan (`docs/m2-plan.md`)
- [x] Baseline in [m2-baseline.md](m2-baseline.md)
- [x] `tests/m2-characterization.test.js`: pin today's behavior for the findings above, so every later change in behavior is visible and listed. Tests named "CHARACTERIZATION" describe behavior M2 will change on purpose (14: P1, P2, P4, P5, P6, P7, P8, P9, P10, P11, P12, P13, P14, P15); tests named "KEEP" describe behavior M2 must not change (2: Review always runs fresh; a 🌐 question attaches nothing). Four simulated M2 changes each turned the matching test red
- [x] No `workcontext.js`, no app-code changes, no deletion of the leftover folder. **Not fully met:** a measurement script of mine created two inert anchor files in the learner's real audit folder (details and the open decision in m2-baseline.md, "Unexpected findings")

### Step 1: `workcontext.js` in core
Validation (server-side secret-file rule shared with the extension, absolute paths, length limits), sessions, seq, active-window choice, legacy isolation (C1), freshness, terminal tagging and 10-minute retention, D1 (`newestFile()` out of every context path), deleted files; `activeEditor()` delegates; the race suite R1–R10 and L1–L3 at unit and bridge level (the bridge accepts protocol 2; the extension doesn't send it yet).

### Step 2: Extension 0.5.0
Session, seq, focus messages, "unshared"/"none" states (no path), `exists`, per-window heartbeat, no file content with "plan"; backward compatible. The learner reinstalls the extension and reloads VS Code. Real VS Code e2e; a short manual checklist for two-window focus if it can't be scripted.

### Step 3: Assembly, recipes, budgets, cache
`assemble(task, { exclude })`; move the runners over (typed questions first, then Debug/terminal, Review/Explain/problem, Code with me, planner, Git coach, Teach/Pair); the D5 cache with C3 boundaries (CB1–CB3); measure the real fit on gemma3:4b.

### Step 4: Inspector and send-time freeze
The one-line summary, chips with ✕ (per question), the frozen snapshot (PF1–PF4), the planner checkbox (D4), Code tab states; screenshots at 460 px and 380 px.

### Step 5: Optional (only if time allows; never blocks the release)
Dev-server errors while the command keeps running (P17), one parse per update, unified error signatures (P16), VS Code e2e cleanup of its own stale folders.

### Step 6: Drills, docs, final baseline
`m2-drills.test.js`; `security.md`, README, `m2-report.md`, CLAUDE.md; the final baseline; the learner commits and tags `m2`.

## Acceptance criteria (M2 is complete when…)
1. All M0/M1 tests and drills pass; every changed expectation is listed with a reason.
2. **The deterministic race suite R1–R10 passes at unit and bridge level with no timers or random delays**, including seq 42 arriving before 41 (41 rejected, the active context stays 42); its three deliberate breaks turn it red.
3. **The preview-freeze tests PF1–PF4 pass**: a send never contains context that was not shown.
4. Legacy isolation L1–L3 and cache boundaries CB1–CB3 pass, with their deliberate breaks.
5. Groq receives zero context in the drills, with every source filled.
6. In real VS Code, a file switch is reflected within 2.5 s; `.env`, untitled or no editor clears the active file within 1 s.
7. A closed or disconnected window's context is never used, with no silent fallback to another window or to a legacy extension.
8. No context path uses newest-by-modification-time; without VS Code, only the D1 file or nothing.
9. Only failed, same-workspace runs ≤ 10 minutes old are attached, always visible and removable per question; runs are removed from memory after 10 minutes.
10. The project tree reaches the planner only with the checkbox.
11. Unchanged content is not re-run for typed questions; Review, Run tests, Debug and explicit verification always run fresh.
12. Budgets are never exceeded and truncation is always marked; the real fit on gemma3:4b is measured and documented.
13. No context reaches the disk (marker scan); assembly ≤ 10 ms at p95 for a 60 KB file; the context store ≤ 250 KB.
14. Docs updated; $0; no new dependencies.

## Regression risks
`activeEditor()` changes meaning (about 20 callers: the characterization tests come first); tests that relied on the newest-file fallback; old/new extension mixes (legacy mode; old cores ignore new fields); Code with me's writable-folder check depends on the editor's workspace; the inspector's layout at 380 px. Privacy: none expected, guarded by the unchanged M1 drills.

## Unknown (to be measured or verified, never assumed)
- Real two-window focus switching (the logic is covered by R5–R9; scripting two real VS Code windows may not be possible, in which case a manual checklist is used in Step 2).
- `onDidChangeWindowState` when moving between two VS Code windows (expected to work; verified in Step 2).
- What Ollama does with a prompt larger than its context (measured in Step 3).
- Shell-integration capture in Windows PowerShell 5.1 terminals.

## $0 check
| Item | Cost |
|---|---|
| Work Context, recipes, inspector | Plain JavaScript, no dependency |
| Extension 0.5.0 | Same packaging script, local install |
| Tests | Fakes and the network guard only |
| Measurements | The local Ollama model on the laptop |
