# Phase 1 Report: Stabilize and Measure

**Date:** 2026-11-10 · **Status:** complete · **New dependencies:** none · **Downloads:** none

## Summary

Kiritan now **checks facts before she talks**. Every JavaScript file gets a syntax check, and lesson files are actually run, so the AI sees the real error. A fact-checker written in plain code removes invented errors, unchecked "it's fixed" claims, and made-up claims about code changes you never made.

Your requests are never dropped. **Stop** cancels thinking and talking in under 30 ms in the real window. **Learning Mode** and **Engineering Review Mode** are now separate, and a full review is always one click away.

Everything is covered by **43 automated tests** plus 2 end-to-end tests of the real window. Model choice is now based on a benchmark of 13 real tasks.

## What was built (by task)

| # | Task | Result |
|---|---|---|
| 1.1 | Test foundation | `node:test` suite plus a **fake Ollama server** (`tests/helpers/fake-ollama.js`), so tests run without a GPU. The 2026-11-10 incident is stored as test data (`tests/helpers/incident.js`). |
| 1.2 | Queue and Stop | Priority queue (`core.enqueue/pump/stop`): your requests wait in order and are never dropped. Automatic jobs wait behind them, and newer ones replace older ones for the same file. An `AbortController` reaches all the way into the Ollama request. ⏹ Stop and Esc in the window, `x` in the terminal. |
| 1.3 | Fact layer | `verify.js`: syntax check for all JS, and lesson files run with a 5 s limit (project files are never run). `guards.js`: removes invented errors, unchecked "fixed / works now" claims, and made-up "you changed X to Y" claims. Real check results go into every review prompt. |
| 1.4 | Two modes | **Learning** (default): GOOD/FIX/HINT/TEST IT, and long code is hidden. **Engineering Review**: A–F with complete code. Kiritan's own code is syntax-checked **and run** for lesson files (only if it uses no modules, files, network, processes, eval or endless loops). 🧾 Full review works in any mode and doesn't change the mode. |
| 1.5 | Robustness | Watcher errors are handled and retried, so deleting a watched folder no longer crashes the app. A VOICEVOX process-id file means an engine left over from a crash is reused or cleaned up, and only after checking that it really is `run.exe`. Electron pinned to `45.2.3`. Navigation and pop-ups blocked. Crashes logged to `logs/errors.log` instead of killing the app. Activity log cached in memory. Questions use your most recently changed file. |
| 1.6 | Benchmark | `bench/`: 13 real tasks with known answers, scored by plain code. 3 runs. Results are in `bench/results/`. |
| 1.7 | UI | ⏹ Stop, 📘/🛠 mode toggle, 🧾 Full review, an evidence bar (`✖ ReferenceError: print is not defined`), 🛡 fact-check notes, the A–F view (your *real* code in A, colored finding labels in B, a check label on C), and a PC load readout in the Today tab. The terminal has the same controls. |
| 1.8 | End-to-end tests | `tests/e2e/stop.e2e.mjs` (fake AI, controlled timing) and `tests/e2e/smoke.e2e.mjs` (real AI and voice, plus PC load measurement). |
| 1.9 | Documentation | README, PLAN, CLAUDE.md, PROGRESS, and this report. |

## Tests that passed

- **`npm test`: 43/43**, in about 5 s, with no GPU. Highlights:
  - **The `print` incident:** the real error reaches the AI. Replaying the 06:13 answer through the app removes the invented `TypeError` and the "fixed / great job".
  - **👀 Look** can't invent an error that isn't on the screen.
  - **"I fixed it, right?"** is never confirmed while the code still crashes. When the code really runs, saying so is allowed.
  - **Concurrency:** 3 questions asked during a running review are all answered, in order, before the automatic review. Duplicate automatic reviews merge.
  - **Stop:** cancelled in under 1 s, the AI connection really closed, the queue cleared, and she still works afterward.
  - **Modes:** Learning hides solutions. Engineering keeps them and checks them. A "senior" version that still uses `print()` is flagged as crashing.
  - Deleting a watched folder doesn't crash the app. A stale VOICEVOX pid never kills an unrelated process. `runSnippet` refuses unsafe code.
- **Stop e2e (real window): 14/14 checks.** Speech stopped in **12–21 ms** and generation in **8–26 ms**. A cancelled answer is never spoken.
- **Smoke e2e (real AI and voice): 12/12 checks.**
  - The evidence bar is visible with the real error.
  - No invented `TypeError` and no "fixed" claim.
  - She spoke the review summary.
  - The full review showed 6 A–F sections, and her code ran with no errors.
  - Today, screen watch and EN/JP all still work.
- **Terminal version:** `--review` showed the real `TypeError` from running the file, and the review explained it correctly.

## Benchmark: what the data says

13 tasks: 7 reviews (including your `print` bug, with and without running), 2 teaching questions, 2 honesty traps, and 2 Engineering reviews. Plugged in.

| Model | Quality (3 runs) | False "fixed" (raw, before the guard) | Speed | Memory |
|---|---|---|---|---|
| gemma3:4b | 86% / 83% / 83% | 0 / 0 / 0 (but invented a code change once) | 58 tok/s | 2.9 GB, 100% GPU |
| qwen3:1.7b (thinking off) | 89%* / 97% / 90% | 0* / 2 / 2 | 118 tok/s | 1.7 GB, 100% GPU |
| llama3.2 (3B) | 93%* / 90% | 0* / 1 | 77 tok/s | 2.6 GB, 100% GPU |
| qwen2.5-coder:7b | 96%* / 87% | 0* / 1 | 19 tok/s | 5.2 GB, **82% GPU** (spills onto the CPU) |
| gemma3:1b | 50%* | 0* | 144 tok/s | 0.9 GB |
| qwen3-vl:2b | 11%* (empty answers) | n/a | n/a | 2.0 GB |

\*Run 1 used the first guard and checks. The first guard missed some phrasings, so run-1 false-claim counts are too low, and two checks rejected correct answers. All of this was found by reading the answers and then fixed.

**Decision: keep gemma3:4b as the default.**
- The quality gap is mostly one "not run" knowledge task (1–2 checks out of 13 tasks, which is noise).
- qwen3:1.7b made a false "you fixed it" claim on the honesty trap in 2 of 3 runs.
- gemma3:4b also handles screenshots, so there's no model switching.
- **Fast mode** is available if you want it: set `"everydayModel": "qwen3:1.7b"` (keep `visionModel` as gemma3:4b).

**Biggest finding:** *every* model made a false "fixed" claim or an invented code change at least once. No small model can be trusted on its own, so the fact-checker is required, not optional.

## Bugs found during Phase 1, and how they were found

| Bug | Found by | Fixed |
|---|---|---|
| The first activity entry was counted twice (Today stats) | Integration test | ✓ |
| The guard missed "Now the code runs without crashing. Good job fixing it!" (qwen2.5-coder) | Benchmark plus reading the answers | ✓ plus a regression test |
| The guard missed the made-up "You replaced `print(a)` with `console.log(a)`" (gemma3) | Benchmark | ✓ plus a regression test |
| The guard treated "see if it runs without errors" (an instruction) as a claim | Benchmark (false positive) | ✓ plus a regression test |
| A "senior implementation" kept `print()`, which passed the syntax check but crashes | Benchmark | ✓ Now run for lesson files |
| The evidence bar was hidden (announced before the review started) | **Screenshot of the real window** (the test had only checked the text) | ✓ plus an event-order test, and the e2e now checks visibility |
| Two benchmark checks rejected correct answers | Reading the answers | ✓ |

## PC load (measured during the real-AI smoke test)

| Process | CPU (whole machine) | RAM |
|---|---|---|
| Kiritan window (Electron, all processes) | avg 4%, peak 10% | avg 510 MB, peak 610 MB |
| VOICEVOX engine (GPU mode) | avg 1%, peak 15% | avg 280 MB, peak 370 MB |
| Ollama runner (gemma3:4b) | avg 5%, peak 9% | avg 850 MB, peak 1.1 GB |
| GPU | busy avg 41%, peak 92% (only while generating) | VRAM avg 3.1 GB, peak 4.4 / 6.0 GB |

Comfortable on a 16 GB laptop. The model leaves memory 5 minutes after the last answer, and quitting frees it immediately.

## Acceptance criteria

| # | Criterion | Status |
|---|---|---|
| 1 | `npm test` passes without Ollama or a GPU | ✅ 43/43 |
| 2 | Typed questions never dropped, kept in order | ✅ test |
| 3 | Stop: under 1 s, request closed, speech stopped, queue cleared, recovers | ✅ test + e2e (8–26 ms) |
| 4 | `print` regression: real error reaches the AI, and the bad answer is cleaned | ✅ tests + real-AI e2e |
| 5 | No invented errors or unchecked "fixed" claims reach you | ✅ guard tests. The benchmark measures raw attempts per model. |
| 6 | Learning vs Engineering, Full review always available | ✅ tests + e2e |
| 7 | Robustness (watcher, VOICEVOX leftovers, crash logging, pinning, navigation lock) | ✅ tests (crash logging is untested by design: it only runs on unexpected errors) |
| 8 | Benchmark saved, roles chosen from data | ✅ 3 runs, decision above |
| 9 | Existing features still work | ✅ smoke e2e + terminal check |
| 10 | Documentation + report | ✅ |

## What's still incomplete, and known limits

- **"Ran with no errors" ≠ "correct."** A wrong average (`NaN`) runs fine, so the guard can only prove "no crash". Exercise tests (Phase 3) will prove correctness.
- **The guard is pattern-based.** It catches the phrasings we've seen (and the tests lock them in), but a new phrasing can slip through. The benchmark is how we'll find new ones.
- **The guard is sometimes too cautious.** In 👀 Look and screen watch nothing gets run, so a true "it runs without errors" can be removed.
- **Questions use the most recently *changed* file,** not the file you have open. Phase 2's VS Code extension fixes that.
- **The benchmark is small** (13 tasks, 3 runs). It's good for catching failures, not for fine model rankings. More tasks will be added over time.
- **Not tested with a real mouse:** dragging, resizing and click-through (CDP can't move the real mouse).
- **Only JavaScript** is run or syntax-checked. Python and PHP checks come later.

## What you should learn from this phase

1. **Code verifies, AI explains** (`verify.js`, `guards.js`). When something must be *true*, check it with code. Use AI only for the explaining. This is the most important engineering idea in Kiritan.
2. **A regression test turns a bug into a permanent guard** (`tests/helpers/incident.js`). The 06:13 answer is now test data, so that exact failure can never quietly come back.
3. **Tests find your own bugs.** The double-counted activity entry was a bug *I* introduced, and a test caught it within minutes.
4. **Measure, don't assume.** The benchmark disproved "the coding model must be the best". qwen2.5-coder was slow, spilled onto the CPU, and made false claims.
5. **Look at the real thing.** A test checked the evidence bar's *text*, but a screenshot showed it was *invisible*. Test what the user actually sees.
6. **Event order matters** (the evidence bar bug). When things happen asynchronously, the order of messages is part of your design. It's a classic race condition, and you'll meet it again in React.
7. **Cancellation is a feature** (`AbortController`). Real software must be stoppable at any moment and still work afterward.

**Matching your learning stage:** read `errors.js` and `guards.js` now. In Stage 5 (testing), add your own test cases to `tests/guards.test.js`. It's perfect QA practice.

## Next: Phase 2, VS Code extension
So Kiritan knows your **open file, selection, editor errors and terminal output**, instead of guessing from the last saved file or the screen.
