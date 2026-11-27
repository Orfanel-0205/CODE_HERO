# Phase 3 Report: The Teaching Engine

**Date:** 2026-11-11 · **Status:** complete
**New dependency:** `acorn` 8.19.0 (JavaScript parser, 0.54 MB, no dependencies of its own, MIT) · **Downloads:** that package only

## Summary

Kiritan now **teaches**, not just reviews. Four modes share one window: **Review**, **Teach** (8 steps), **Pair** (step by step) and **Debug** (from a real error).

A **hint ladder** goes from a guiding question to the full solution. It's **enforced in code**: levels 1–3 can never show real code, level 4 only allows blanks, and level 5 waits until you've tried.

Lessons now have **real tests**. They run on every save, decide which step you're stuck on, and are the only thing that proves "it works".

Most teaching content is **hand-written and machine-checked**: every example is run, and every quiz answer is proven by running the code. The local AI only handles the personal parts (connecting a concept to *your* code, hints for problems without hand-written ones, feedback on Pair steps), and its output is filtered.

## What was built

| # | Task | Result |
|---|---|---|
| 3.1 | Code reader (`analysis.js`, acorn) | Concepts used (with lines), plus 6 mistake detectors with no AI: unknown function (`print`), `=` in a condition, `==`, using a result that's never returned, `<= length` loops, changing a `const`. Works on unsaved code from VS Code too. |
| 3.2 | Curriculum (`curriculum/`) | **14 Stage 1 concept cards** (explanation, why it exists, example and output, real-world use, a task, spoken line) with **28 check questions** (19 "what does this print?" answers proven by running), plus **4 error cards** with message patterns. |
| 3.3 | Exercises with tests | A kit (`lessons/_kit/kit.js`: runs your file in a sandbox, 2 s limit per call), a test reporter, and a runner that can test unsaved code. **Lesson 01** now has 6 tests. The new **Lesson 02** (arrays, loops, edge cases) has 9. Reference solutions must pass every test. |
| 3.4 | Hint ladder (`hints.js`) | Levels 1–5, enforced in code. Exercise hints are hand-written (and checked against the ladder rules by a test). Other problems get AI hints, filtered to their level. Level 5 needs a changed save or an explicit confirmation, and even level-5 code is run before you see it. |
| 3.5 | Teach mode | 8 steps. Steps 1–4 and 8 come from cards (no AI), step 5 connects the concept to your code (AI), step 6 is your turn (and links to the lesson's matching step), step 7 is a review focused on that concept, and step 8 is a quiz graded by code. Start it from a concept chip, "teach me X" in the Ask box, or VS Code's *Teach me this code*. |
| 3.6 | Pair mode | An AI plan becomes tracked steps, and in an exercise the lesson's own steps are used. *Check my step* looks at the current step only: tests decide when there are tests, otherwise it's the AI's labeled opinion. You press Next. It ends with your test plan, which she reviews. |
| 3.7 | Debug mode | Starts from a real error (running your file, your last failed terminal command, or VS Code's error list). You name the error type and line (graded by code), then an error card plus a code-reader note, then hints (the first two hand-written for "X is not defined"), then a fix that's **verified by a rerun** (with an automatic rerun on save), then one reflection note. |
| 3.8 | Stage-matched rubric | Reviews get a depth rule per stage. Stage 1: correctness, edge cases, readability, naming, and "don't bring up SOLID, design patterns, Big-O". |
| 3.9 | Window and VS Code | A mode bar, concept chips, mode panels, a hint panel with level dots and *More help* / *Show solution* (with a confirmation), a tests panel, and a 🧪 Run tests button. Extension **v0.2.0** adds *Teach me this code*, and *Start a guided session* now opens Pair mode. The terminal version gets `t` (tests), `n` (next hint) and `g`/`G` (solution). |
| 3.10 | Learning evidence | Quiz answers, test runs, hint levels (including "solution without trying"), teach starts and finishes, debug steps and Pair steps go into `logs/activity.jsonl` for Phase 6. Your place is saved in `logs/teaching.json`. |

## Tests that passed

- **`npm test`: 104/104** (about 8 s, no GPU). New in Phase 3:
  - **Code reader (8):** finds `print` in your real `hello.js` (lines 6, 11, 18) without running it, finds all 6 mistakes, no false alarms on correct code, tells pseudocode from real code.
  - **Curriculum (7):** every example prints exactly what its card says, every output answer is proven by running, every detected concept has a card.
  - **Exercises (8):** reference solutions pass, your print file fails with *"Your file crashed: ReferenceError: print is not defined (line 6)"*, the "max starts at 0" bug is caught by exactly one test, an endless loop fails in seconds, your file is never touched, and every hand-written hint obeys the ladder.
  - **Hint ladder (8):** a "hint" that leaks the whole solution is cut down correctly at every level, plus plan and verdict parsing and the stage rubric.
  - **Teacher (11):** the full Teach flow (only step 5 calls the AI), exercise hints with no AI call and the solution gated, AI hints filtered and level 5 verified, Pair on an exercise (tests decide) and on a free goal (you decide), the full Debug flow (fixed only after a rerun), "teach me loops", VS Code's teach and guided commands, restart restores your place, and "it works" allowed only when tests pass.
- **Window tests:** **Teach e2e 19/19** (new, fake AI), plus Stop 14/14, real-AI smoke 12/12, and real VS Code 8/8 (all from earlier phases, still passing).
- **Real-AI check (gemma3:4b):** a review created the problem. Hint levels 1–4 obeyed their rules even before filtering (0 violations in this sample), the level-5 solution passed its run check, and Teach step 5 used the real line numbers.

## Bugs found during Phase 3

| Bug | Found by | Fixed |
|---|---|---|
| False alarm: `setTimeout(() => log(x))` flagged as "using a result that's never returned" | Code reader test | ✓ |
| Exercise tests skipped everything when started from inside another test run (`NODE_TEST_CONTEXT`) | Exercise test | ✓ clean environment |
| An endless loop inside a called function froze the tests for 20 s | Exercise test | ✓ every call has a 2 s limit, with a friendly message |
| "Run tests" without a known file picked the test kit itself | Teacher test | ✓ your own files come first |
| Without VS Code, Pair mode ignored the file you were working on | Teach window test | ✓ falls back to your last saved file |
| **The real AI copied the prompt's line numbers into its code** (`1| function…`), so a correct solution failed its check | Real-AI check | ✓ copied line numbers are stripped (plus a regression test) |
| Concept chips took 3 rows, and the error box lost its line breaks | Screenshots | ✓ |
| Three of my own test expectations were wrong (a line number, the answer choices, 0/9 vs 1/9) | Running the tests | ✓ tests corrected, code unchanged |

## Acceptance criteria

| # | Criterion | Status |
|---|---|---|
| 1 | Hint levels enforced: no code at 1–3, blanks only at 4, level 5 gated | ✅ tests with leaky AI answers + window test |
| 2 | Exercise hints with no AI call | ✅ test + window test |
| 3 | Teach mode: all 8 steps, quiz graded by code and recorded | ✅ test + window test |
| 4 | Code reader finds `print` without running, no false alarms | ✅ |
| 5 | Curriculum content validated automatically | ✅ examples and answers are run |
| 6 | Exercises: reference passes, your file fails clearly, unsaved code testable | ✅ |
| 7 | Pair: tracked steps, checks the current step, you decide Next, survives a restart | ✅ |
| 8 | Debug: type and line graded by code, "fixed" only after a rerun | ✅ test + window test |
| 9 | Review depth matches your stage | ✅ |
| 10 | Phase 1–2 tests and window tests still pass | ✅ |
| 11 | Documentation + report | ✅ |

## Honest limits

- **Content covers Stage 1 only:** 14 concepts and 2 exercises. More are written in Claude sessions over time. Concepts like `async` or classes show as chips without a lesson yet.
- **AI hints for review problems depend on the small model.** The filter keeps the *level* honest, but not the *quality*. In the real-AI check, the level-3 pseudocode was vague. Hand-written exercise hints are much better.
- **For goals that aren't exercises, Pair feedback is the AI's opinion.** It's labeled that way, and you decide.
- **Debug asks the type question** only for the 4 common error types (others skip straight to the line).
- **Each concept has 2 quiz questions,** so they repeat after that.
- **VS Code needs a window reload** (Ctrl+Shift+P → *Developer: Reload Window*) to use extension v0.2.0's new command.
- **Learning evidence is recorded but not used yet.** That's Phase 6.

## What you should learn from this phase

1. **Tests are executable requirements** (`lessons/*/tests`). Read `02-scores/tests/scores.test.js` before writing `scores.js`: it tells you exactly what "done" means. That's how professional teams work.
2. **Edge cases first:** empty lists, a single item, negative numbers. Lesson 02's tests are a QA engineer's checklist turned into code.
3. **Parsing beats pattern-matching** (`analysis.js`): understanding structure is more reliable than searching text, which comments and strings can fool.
4. **Validate your own content** (`tests/curriculum.test.js`): even teaching material can have bugs, so it's tested like code.
5. **State machines** (`teaching.js`): each mode is a series of steps with clear rules for moving between them. You'll use the same idea for forms, games and checkout flows.
6. **Make the right thing the easy thing:** the hint ladder makes trying first the natural path, but never forbids the solution.

**Your next steps:**
1. Fix `print` in Lesson 01 with the tests running (`node --test`).
2. Try 🐞 Debug on the crash.
3. Do Lesson 02 using the hints only when you're stuck.

## Next: Phase 4, Voice tutoring
Sentence-by-sentence speech, pause/resume/speed, interrupting her, and (optional) local Whisper voice input.
