# Phase 4 Report: Voice Tutoring

**Date:** 2026-11-11 · **Status:** complete
**New dependencies:** none · **Downloads:** none (Whisper is ready as an opt-in: `npm run setup:whisper`)

## Summary

You can now **talk to Kiritan** and she **talks back better**.

- **Voice input:** press 🎤 or **Ctrl + Alt + Space** (works even while you're typing in VS Code), speak, and press again. Your speech is written down **offline** by the speech recognizer built into Windows, and the recording is deleted right away. Short commands ("run the tests", "more help", "next step", "stop") run directly. Anything else becomes a question, and "teach me loops" opens Teach mode.
- **Speech, sentence by sentence:** she starts talking as soon as the first sentence is ready, while the rest is still being made. You can pause, resume and change her speed (0.8×–1.6×) right next to her speech bubble. A new question, Stop, the bubble, Esc or 🎤 all interrupt her.
- **She never reads code aloud.** Code blocks are skipped, short code names are spoken like a person would say them ("console dot log"), paths become file names ("hello dot js"), and symbols become words ("triple equals").
- **More spoken guidance** in Teach, Pair and Debug: one key sentence per step, with the details on screen.

## What was built

| # | Task | Result |
|---|---|---|
| 4.1 | Sentence-by-sentence speech (`speech.js`) | `SpeechPipeline` makes audio one sentence at a time and sends each one as soon as it's ready. A newer speech or Stop cancels the rest. If the first sentence fails, the Windows voice takes over. |
| 4.2 | Speech cleanup (`prepareSpeechText`) | Skips code blocks and links, and shortens paths. Long inline code becomes "this code". Symbols, file names, decimals and numbers become words (Japanese keeps its digits). Capped at 500 characters and 8 sentences. Used by the terminal version too. |
| 4.3 | Pause / resume / speed / interrupt | ⏸/▶ and a speed button next to her bubble. A speed change also applies to the sentence playing now (`playbackRate`) and is saved in `cache/settings.json`. Asking, recording, Stop, Esc and clicking the bubble all interrupt her. |
| 4.4 | Voice input (`voice-input.js`) | Records in the window (MediaRecorder → 16 kHz mono WAV), sends it to the main process, writes it down offline, then deletes the temp file. **Windows recognizer** (built in, no download) with a phrase list so commands are heard reliably. **Whisper** (whisper.cpp) is supported, but only if you install it. `voiceInput.engine`: `auto`, `windows`, `whisper` or `off`. |
| 4.5 | Spoken commands (`voice-commands.js`) | 15 commands, recognized by plain code (no AI), and only as a **whole** short sentence. "Why should I stop the loop?" is a question, never "stop". "Next" and "back" follow the current mode. |
| 4.6 | Global hotkey and mic safety | Ctrl + Alt + Space (configurable) works from any app. Only Kiritan's own page may use the mic, audio only (never the camera). Recordings are limited to 15 s and 2 MB. |
| 4.7 | Spoken guidance (`teaching.js`) | Teach: one line per step. Pair: "Step 2 of 4: …". Debug: the error's meaning, where to look, "Correct!" / "Not quite". |
| 4.8 | Whisper setup (opt-in) | `npm run setup:whisper` **only shows** what it would download (names, sizes, sources). `-- --yes` downloads into a new temp folder, **checks both files against their published SHA-256**, and installs only the program and its DLLs plus the model into `tools/whisper` (git-ignored). Delete that folder to remove it. |

## Tests that passed

- **`npm test`: 111/111** (no GPU). New in Phase 4 (7 tests):
  - Code is never read aloud (blocks skipped, long inline code becomes "this code").
  - Paths, file names, symbols, links and numbers are spoken naturally. Japanese keeps its digits.
  - Sentence splitting: short pieces joined, long ones cut at commas and then between words, Japanese punctuation handled.
  - Pipeline: the first sentence arrives well before the last, in order. New speech or Stop cancels the rest. A failing voice returns `false` so the Windows voice can take over.
  - Commands only match whole sentences ("why should I stop the loop early?" is a question).
  - **The real Windows recognizer** hears "Run the tests", "More help", "Next step" and "Teach me loops" correctly, offline, from audio made by Windows' own text-to-speech.
- **Voice window test (new): 27/27.** Real window, real VOICEVOX, real recognizer, fake AI. Chromium's built-in test microphone plays a WAV as if you spoke:
  - 🎤 → "teach me loops" → written down offline → Teach mode on Loops, and she says the lesson start.
  - A spoken "next step" goes through the real app and moves the lesson to step 2. No AI was used for commands or "teach me".
  - A 3-sentence answer is spoken in 3 sentences, in order, with no code read aloud and "console dot log" said naturally.
  - ⏸ really pauses (the audio position doesn't move), ▶ resumes, the speed changes the sentence playing now, Stop drops the sentences still on their way, and a new question interrupts her.
- **All earlier window tests still pass:** Stop 14/14, Teach 19/19, real-AI smoke 12/12 (gemma3:4b + VOICEVOX), real VS Code 8/8.
- **Timing (fake AI, real VOICEVOX on the GPU):** the first sentence was ready **~0.85 s** after asking, and the third ~0.8 s after the first. Speaking all at once, she would have started at ~1.6 s. Longer answers save more. The Windows recognizer takes **~1.7–2.0 s** per utterance (most of that is starting PowerShell).

## Bugs found during Phase 4

| Bug | Found by | Fixed |
|---|---|---|
| **The recognizer heard nothing from the mic**, though the same audio file was heard perfectly | Voice window test, then saving and comparing the recorded WAV | ✓ Chromium's echo cancelling, noise removal and auto volume distorted clear speech (peak clipped at 1.0). Raw audio is heard correctly. She's silent while you talk, so echo cancelling isn't needed. |
| The "voice input ready" message overwrote "⏹ Stopped." in the status bar | Stop window test | ✓ The background check only reports problems. The hotkey is in the 🎤 tooltip. |
| Waiting for the recognizer check (PowerShell, ~1 s) would have delayed the window opening | Code review | ✓ The check runs in the background and the 🎤 button enables itself when ready |
| Code inside a GOOD/FIX section showed raw ```` ``` ```` fences (older bug) | Screenshot | ✓ Sections use the same renderer as free text |
| The hint panel title showed raw backticks (older bug) | Screenshot | ✓ |
| The sentence splitter couldn't cut a long sentence with no punctuation | Unit test | ✓ Cuts between words |
| Japanese "すごいですね。" was glued to the next sentence (the English length rule) | Unit test | ✓ Japanese has its own thresholds |

## Acceptance criteria

| # | Criterion | Status |
|---|---|---|
| 1 | Voice questions, offline, with a text fallback | ✅ window test (🎤 → Teach mode). The Ask box still works. Nothing is sent online. |
| 2 | Spoken explanations and debugging guidance | ✅ Teach/Pair/Debug step lines, review summaries |
| 3 | Interruptible speech: Stop, pause/resume, adjustable speed | ✅ window test (pause holds position, speed applies now, Stop drops what's still coming) |
| 4 | Never reads source code aloud; short speech, details on screen | ✅ unit tests + window test |
| 5 | Doesn't block coding while generating audio | ✅ sentences are made in the background in the main process. The window and the AI queue keep working. |
| 6 | English primary, Japanese optional | ✅ EN/JP button unchanged. Japanese text keeps digits and splits on 。！？ (the recognizer is English only) |
| 7 | Voice pair programming (optional) | ✅ commands work in every mode: "check my step", "next step", "more help", "run the tests" |
| 8 | Local Whisper only with approval | ✅ nothing downloaded. `npm run setup:whisper` shows the plan; `-- --yes` installs with hash checks. |
| 9 | Existing features preserved | ✅ all earlier tests and window tests pass. The character and her talking animation are unchanged. |

## Honest limits

- The Windows recognizer is good at **short commands and simple questions**, but weaker at long, free-form dictation and coding words. Whisper base.en is clearly better there, and it's one command away if you want it.
- Each recognition starts a fresh PowerShell (~1 s overhead). A warm background process could make this faster later.
- Voice input is English only (both engines are set to English).
- Pause/speed controls exist for VOICEVOX speech. The Windows fallback voice can only be stopped.
