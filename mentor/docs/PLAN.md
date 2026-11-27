# Kiritan: Architecture Assessment and Implementation Plan

**Status:** approved on 2026-11-10.

- **Phase 1: ✅ complete (2026-11-10).** See `docs/phase-1-report.md`. 43 tests, 2 e2e tests, 3 benchmark runs. gemma3:4b stays the default model.
- **Phase 2: ✅ complete (2026-11-10).** See `docs/phase-2-report.md`. Extension installed and verified in the real VS Code, 62 tests.
- **Phase 3: ✅ complete (2026-11-11).** See `docs/phase-3-report.md`. Teach/Pair/Debug modes, an enforced hint ladder, exercises with tests, 14 concept cards, 104 tests + 4 window tests.
- **Phase 4: ✅ complete (2026-11-11).** See `docs/phase-4-report.md`. Sentence-by-sentence speech with pause/resume/speed, code never read aloud, offline voice input (Windows recognizer, Whisper opt-in), spoken commands, 111 tests + 5 window tests.
- **Phase 4.5: ✅ complete (2026-11-13), added at the learner's request.** See `docs/phase-4.5-report.md`. Groq as the main brain with Ollama as backup, and "Code with me" (proposals you accept or reject, checked by code first). Benchmarked on the real Groq: gpt-oss-120b kept.
- **Phase 4.6: ✅ built (2026-11-19), added at the learner's request ("a senior pair coder").** See `docs/phase-4.6-report.md`. Live comments (technical terms, SQL injection check), project planner + build steps with teaching notes, PostgreSQL checks in a rolled-back sandbox, and the Git coach. 172 tests + 8 window suites. ⏳ SQL checks are waiting for the learner's one-time pgAdmin setup.
- **Next: Phase 5** (project awareness: Kiritan reads the files your file imports; screen assistance). Then the "soon" list from 2026-11-13: a "Try my API" button, more security checks in the code reader, running project tests in proposals, and code-writing tasks in the benchmark.
- **Decisions:**
  - Extension loaded locally.
  - Small, explained dependencies are OK.
  - **Groq (free plan) is the main brain, after the benchmark; Ollama stays the backup** (no single point of failure). **Screen text stays local only.** The key lives in `mentor/.env`, never in Git (decided 2026-11-13).
  - **Code with me:** Kiritan may write code as proposals you accept. In `lessons/` she asks "hint first?" before writing; in `projects/` she writes at full speed (decided 2026-11-13).
  - **Database: the learner's own PostgreSQL 18** (pgAdmin 4 to view it). Kiritan checks SQL as the limited user `kiritan_checker` in `kiritan_sandbox`, always rolled back. Apps get their own database and user (least privilege). `pg` is the one new dependency (decided 2026-11-19).
  - **Git: Kiritan only reads Git**; the learner runs every add/commit/push (decided 2026-11-19).
  - Voice input (Phase 4): the offline Windows recognizer by default; whisper.cpp only if installed with `npm run setup:whisper -- --yes`.
  - **Learning Mode** (hint ladder) and **Engineering Review Mode** (full A–F) are separate, and a full review can always be requested explicitly.
**Sources:** the learner's two briefs: (1) "Kiritan: AI pair programmer and personal software engineering mentor" and (2) "Kiritan: senior engineer code review and technology mentor".

---

## 1. Audit: what exists today

| Module | Lines | Job |
|---|---|---|
| `core.js` | 637 | Brain (EventEmitter): config, file watcher, job queue, AI calls, screen watch, activity log |
| `ai.js` | 79 | Ollama client: list, load, unload, streaming chat |
| `prompts.js` | 130 | Mentor rules, review/ask/screenshot/watch prompts, section parser |
| `errors.js` | 37 | Regex error patterns for screen watch |
| `screen.js` | 130 | Screenshot, foreground-app check, screen fingerprint, Windows OCR (PowerShell + WinRT) |
| `voicevox.js` | 106 | VOICEVOX engine start/stop, synthesis, portrait, credit, speech text cleanup |
| `voice.js` | 83 | Terminal speech (VOICEVOX through SoundPlayer, or the Windows voice) |
| `index.js` | 175 | Terminal front-end |
| `app/main.js` | 205 | Electron main: window, IPC, voice, portrait cache |
| `app/renderer.js` + `index.html` + `style.css` | 849 | Floating UI: Review/Code/Today tabs, bubble, voice-reactive animation |

**Dependencies:** Electron (dev) only. Everything else uses built-in Node.js, PowerShell and WinRT.

### Works and tested (2026-11-09)
- Review on save, in 4–12 s with gemma3:4b. The correct line is highlighted in the Code tab.
- VOICEVOX Kiritan voice (GPU mode, about 0.4 s per sentence) with voice-reactive animation. The engine starts and stops automatically.
- Floating, transparent, always-on-top window that is hidden from screen captures.
- 👀 Look: screenshot + OCR + vision model.
- Screen watch: OCR + regex. 4/4 drawn test screens correct, and it stayed quiet on code that mentions `Error`.
- Ask box, Today tab (stats and streak), EN/JP toggle, terminal version, clean quit.

### Real-world evidence (first real use, 2026-11-10 06:13)
- **👀 Look gave a confidently wrong diagnosis.** It invented `TypeError: ... reading 'print'`, claimed `a` had no value, and said "We've fixed the error... Great job!" The real bug is `print is not defined` (`print` doesn't exist in JavaScript).
- **The question "how would a senior developer do this?" got an unrelated generic answer** about an `add()` function, because no file had been saved this session and Kiritan had no idea what was open.

**Conclusion:** the biggest weakness isn't missing features. It's **grounding**. A small model guessing from pixels, with no structured context, will be confidently wrong. Fix that before adding anything else.

### Bugs and risks found

| # | Severity | Problem | Where |
|---|---|---|---|
| B1 | High | The queue has one `pendingJob` slot. A typed question can be silently replaced by an auto-review, or the other way around. | `core.enqueue` |
| B2 | High | No request cancellation (no `AbortSignal`). You can't stop a long answer, and there's no Stop button. | `ai.chat`, UI |
| B3 | High | Hallucinated diagnoses and false praise ("fixed", "great job") with no evidence. Honesty is only asked for in the prompt, never enforced. | prompts, Look flow |
| B4 | Medium | Questions only see code if a file was saved during this session. Kiritan doesn't know the active file. | `runQuestion` |
| B5 | Medium | `fs.watch` has no `'error'` handler, so deleting or renaming a watched folder can crash the app. | `startWatching` |
| B6 | Medium | The VOICEVOX engine is orphaned if the app crashes. There's no handling for the VOICEVOX editor using the same port. | `voicevox.js` |
| B7 | Medium | The whole summary is synthesized before playback starts. No pause/resume or runtime speed control. | `main.js` speak |
| B8 | Low | `activity.jsonl` is fully re-read 3 times per job, so it gets slower as the log grows. | `todayStats`, `todayActivity` |
| B9 | Low | The learner level is parsed from PROGRESS.md text, which is brittle. | `currentLevel` |
| B10 | Low | Electron version is a caret range, not pinned. No navigation or new-window lock in Electron. | `package.json`, `main.js` |
| B11 | Untested | Drag, resize, click-through and terminal key shortcuts have never been tested with a real mouse and keyboard. | UI |
| B12 | Gap | No automated tests in the repo. Only throwaway scripts. | n/a |

### Gaps compared with the brief

| Brief | Today |
|---|---|
| Editor awareness (active file, selection, diagnostics, live changes) | Only file-save events |
| Teaching engine, hint ladder, verification questions | A prompt asks for it. The app doesn't enforce it. |
| Learner memory, competency tracking, spaced review | An activity log only |
| Voice questions, pause/resume, speed control | Output only |
| Project awareness (surrounding files, architecture) | Single file plus LESSON.md |
| Model roles, benchmarking, cancellation, resource monitoring | One model, chosen by hand |
| Modes: teach / pair / review / debug, dashboard, settings | One review view |

---

## 2. Architecture principles (decisions)

1. **Code verifies, AI explains.** Facts come from deterministic sources: editor diagnostics, terminal output, test results, syntax checks and regex. The model only explains and teaches. *Why:* the 06:13 incident.
2. **The app enforces teaching rules, not the prompt.** The hint level is a state machine in code. At levels 1–3, code blocks are removed from the model's output before you see them. "Fixed" or "correct" claims are only allowed when a check actually passed. *Why:* small models ignore instructions.
3. **Exact context beats a bigger model.** A 4B model with the exact file, the error and the line does better than a 20B model guessing.
4. **Local first, one model in memory, measured.** Models are chosen from benchmarks on this laptop, never assumed. Nothing big is downloaded without asking.
5. **Learner data is plain files you can read.** `learner.json` and JSONL logs can be inspected, corrected and reset. Moving them to SQLite or PostgreSQL later becomes your own backend-stage project.
6. **Small, shippable phases.** Each phase works on its own, has tests, and fits in about 1–2 Claude sessions, because sessions depend on whether a paid plan is available.
7. **Few dependencies.** Each new package needs a reason written down.
8. **Right-sized engineering.** Every review finding gets one label: **Incorrect** / **Works but incomplete** / **Maintainability** / **Production risk** / **Optional enhancement**. Code is never called bad just because it isn't enterprise-grade, and the review says when the simple version is the right one.
9. **Hints while solving, full review after.** *(This reconciles brief 1 "never reveal the full solution" with brief 2 "always show the complete senior implementation".)*
   - While an exercise is unsolved or broken → the hint ladder (levels 1–5).
   - Once your attempt works, or for real project code (not a lesson answer) → the full senior review (A–F) with complete improved code.
   - You can ask for level 5 at any time.

---

## 3. Target architecture

```
 VS Code / Cursor ── kiritan-vscode extension ──┐   active file, selection, cursor, diagnostics,
 Other editors ───── file watcher (fallback) ───┤   terminal command output, workspace
 Screen (opt-in) ─── OCR + error patterns ──────┤
                                                ▼
                 Bridge: HTTP on 127.0.0.1, random port + token file
                                                │
                 Context Engine: change detection, debounce, size limits, project map, retrieval
                                                │
                 Teaching Engine: modes (Teach / Pair / Review / Debug), hint-ladder state machine,
                                  8-step teaching flow, check questions, output guards
                                                │
     ┌───────────────┬───────────────┬─────────┴───────┬────────────────┬──────────────┐
  Model Router    Verifier        Learner Model     Voice             UI (Electron)
  providers,      run tests,      skills graph,     VOICEVOX chunks,  companion, modes,
  roles, queue,   syntax check,   evidence, spaced  pause/resume,     dashboard, roadmap,
  cancel, unload  diagnostics     review, JSON      speed, voice in   settings, privacy
```

## 4. Model roles (to confirm with measurements)

| Role | Candidate | Known so far |
|---|---|---|
| Fast teaching and chat | gemma3:4b | 44 tok/s, 100% GPU (on battery) |
| Code analysis | gemma3:4b vs qwen2.5-coder:7b | 7B spilled to CPU at 4096 context (4 tok/s, battery). Re-test plugged in with smaller context. |
| Deep reasoning | gpt-oss:20b (not installed, optional, about 14 GB) | Not measured |
| Vision (manual Look only) | qwen3-vl:2b vs gemma3:4b | gemma3:4b hallucinates errors, so OCR always comes first |
| Embeddings and retrieval | nomic-embed-text (installed) | Not measured |

Rule: never two models in VRAM at once. VOICEVOX GPU mode also uses the GPU, so measure them together.

---

## 5. Phased plan

Each phase ends with a report: what was built, what changed, what works, which tests passed, what's still incomplete, and what you should learn from it.

### Phase 1: Stabilize and measure (about 1 session)
- Fix B1 (priority queue: your requests are never dropped, and auto jobs merge), B2 (AbortController and a **Stop** button), B3 (honesty guards: no "fixed" or "great job" without evidence, and a fixed SAY line), B5, B6, B10.
- `tests/` with `node:test` (no dependencies): errors, section parsing, speech prep, queue, activity stats, config merge. An end-to-end smoke test of the window through the DevTools protocol.
- `bench/`: measure every installed model plugged in (load time, tok/s, VRAM), plus a **quality eval** on buggy snippets with known answers, including the real `print` bug. Pick model roles from the data.
- A resource readout in the UI (RAM, VRAM, current model).
- **Done when:** all tests pass, the benchmark report is saved, and Stop cancels within 1 s.
- **You learn:** queues, async cancellation, why tests matter.

### Phase 2: Editor awareness through a VS Code extension (about 2 sessions)
- `kiritan-vscode/`: plain JavaScript, no dependencies, loaded from your extensions folder (no store publishing). It also works in Cursor.
- It sends: the active file and language, selection, cursor, **diagnostics**, workspace root, changes (only after 2 s idle and only if the content changed), and **terminal command output** through VS Code shell integration. So when you run `node hello.js`, Kiritan gets the exact `ReferenceError: print is not defined`.
- Commands: *Ask Kiritan about selection*, *Explain current function*, *Review this file*, *Start guided session*.
- The bridge only listens on 127.0.0.1, uses a token, and rejects browser requests.
- The file watcher stays as the fallback for other editors.
- **You learn:** events, debouncing, HTTP, APIs, local security.

### Phase 3: Teaching engine and hint system (about 2 sessions)
- Explicit modes: Teach / Pair / Review / Debug.
- A hint-ladder state machine (levels 1–5) for each problem. Code is removed from the output at levels 1–3, level 4 shows partial code with blanks, and level 5 only comes after an attempt or a request. Always explained.
- The 8-step teaching flow: concept → simple explanation → why it exists → small example → link to your project → you implement → review → one check question.
- Concepts are detected in your code by **code**, not AI (functions, loops, conditions, arrays, objects, template strings, async...).
- **Concept cards and a question bank** with known answers. Check questions (multiple choice, or "predict the output") are graded by code, not by the model.
- **Exercises with tests** and a *Run tests* button, so a pass or fail is real evidence.
- The Senior Review rubric (correctness → business logic → edge cases → complexity → readability → … → testability) is **matched to your stage**. No SOLID talk in Stage 1, and it says so when the simpler solution is better.
- **Senior review format (brief 2):** A. Your current code → B. Review (what's correct, what could fail, assumptions, improvements, each with a principle-8 label) → C. The senior engineer's complete implementation → D. Explanation of each change → E. Alternatives (simple / production / scalable, only when relevant) → F. One exercise for you to do yourself, reviewed afterward.
- **The senior code is checked before you see it.** Kiritan's improved implementation goes through a syntax check and the exercise tests. If it fails, it's labeled "unverified" or not shown. A small model's "better code" can be broken, so code verifies it.
- The review panel shows A–F as sections. The voice only speaks the short summary.
- **You learn:** the concepts themselves, state machines, and comparing your code with a senior's.

### Phase 4: Voice tutoring (about 1 session)
- Speech generated one sentence at a time (the first sentence plays while the next is generated), so coding is never blocked.
- Pause, resume and stop, a speed slider, and she stops talking when you start.
- Voice explains in short. Details show on screen, and she never reads code aloud.
- **Voice input (needs your decision):** local whisper.cpp with push-to-talk (opt-in download, about 150 MB). We won't use the browser's speech API, because it sends audio to Google. Windows voice typing (Win + H) works with no setup, but it uses Microsoft's online recognition.
- **You learn:** streaming, audio, concurrency.

### Phase 5: Project awareness and screen assistance (about 2 sessions)
- A project map that respects ignore rules and size limits, detects frameworks from `package.json`, and follows imports so Kiritan sees the files around the current one.
- Local retrieval with nomic-embed-text, re-indexed only when files change.
- Screen: OCR stays first. An allowlist and denylist of apps, skipping windows with titles that look sensitive (password managers, banking, chat), and a clear "watching" indicator. It stays off by default.
- **You learn:** trees and graphs, search, embeddings, privacy engineering.

### Phase 6: Learner memory and adaptive curriculum (about 2 sessions)
- `learner.json`: a skills graph (stages 1–9 → concepts), with evidence for each concept: tests passed, hint level needed, quiz answers, review findings, repeated mistakes. Mastery has decay. **No promotion just for finishing lessons.**
- Spaced review (Leitner boxes) for concepts you struggled with, and a "due today" queue.
- "Where we left off": a summary written at the end of each session and shown when the app opens.
- A dashboard with the roadmap, skills, common mistakes and the next lesson. Records can be edited or reset.
- Lesson content is written in Claude sessions and saved to `lessons/`. The local model doesn't write the curriculum, because it isn't reliable enough.
- **You learn:** data modeling, JSON, the spaced-repetition algorithm.

### Phase 7: Advanced mentorship and technology advisor (ongoing, as your stage grows)
- Review depth that grows with your stage: hints about nested loops and complexity, trade-off discussions, architecture decision records, system design exercises.
- **Engineering judgment (brief 2):** concept cards for separation of concerns, SOLID, clean architecture, design patterns, validation, error handling, API and database design, security and performance. They're shown **only when your actual code calls for one**, never as a theory dump.
- **Technology advisor (brief 2):**
  - When you start a project or feature, a **requirements intake** asks about users and scale, existing architecture, your experience, performance and security needs, budget, deployment and maintenance.
  - Recommendations come from a **curated, dated decision base** (`mentor/knowledge/tech-decisions.json`), written and refreshed in Claude sessions. Each option lists its fit, pros and cons, team level, and switching cost.
  - The local model explains *within* that base and never makes up libraries. This includes "is switching worth the cost?" checks.
  - Nothing is recommended by default. React, Node or Python only appear when the requirements point there.
- An optional deep-reasoning model, only after measuring it on this laptop.
- **Honest limit:** a 4B model's opinions on technology are often out of date or invented. That's why the decision base exists, and why big architecture calls should also be checked with Claude when you can.

### Phase 8: Polish and prepare to expand (about 1 session)
- UI modes, model and privacy settings, session history, documentation, packaging.

**Estimate:** about 11 Claude sessions in total. The order is chosen so every finished phase is useful on its own.

---

## 6. Out of scope for now
- ~~Cloud AI providers~~: added in Phase 4.5 (Groq, optional, with Ollama as backup; never required).
- Sending every keystroke to a model, or recording the screen continuously.
- Kiritan writing whole features without you seeing them: Phase 4.5 writes code only as **proposals you read and accept**, one step at a time.
- Inline autocomplete (grey ghost text): revisit after the learner has used Code with me for a while.

## 7. Open decisions (the learner decides)
1. Start Phase 1 now?
2. Install the VS Code extension unpacked from your extensions folder (no publishing)?
3. Allow small, justified dev dependencies when they replace fragile hand-written code? (For example `acorn`, a tiny JavaScript parser for concept detection, and `@types/node` so VS Code flags `print` as undefined.)
4. Voice input: ✅ decided in Phase 4. The offline Windows recognizer is the default (no download). whisper.cpp is opt-in with `npm run setup:whisper -- --yes`.
5. Confirm principle 9: hints while solving an exercise, full A–F senior review once your attempt works (or for project code).

## 8. Honest limits
- Small local models are good at **explaining fundamentals when given exact context**. They're unreliable at reading images, judging whether you understood something, and deep architecture. The plan works around this with checks done by code. For truly senior-level design reviews, use Claude when you have access.
- No software can promise it will never crash. This plan adds safeguards, monitoring and recovery instead.
- Your 5 hours a week are for **learning**, not for maintaining Kiritan. Claude builds Kiritan. You study parts of it when your stage matches (for example, read `errors.js` in Stage 1 and write its tests in Stage 5).
