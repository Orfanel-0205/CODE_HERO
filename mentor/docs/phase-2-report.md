# Phase 2 Report: VS Code Awareness

**Date:** 2026-11-10 · **Status:** complete (two things to check by hand, see "Still to check")
**New dependency:** `@types/node` 24.19.2 (development only, type descriptions, 2.6 MB, brings `undici-types`) · **Downloads:** that package only

## Summary

Kiritan no longer guesses what you're working on. A small VS Code extension (11 KB, no dependencies) tells her:
- **the file you have open** (including unsaved changes)
- **your selection** and **cursor line**
- **VS Code's own error list**
- the **output of coding commands** you run in VS Code's terminal

It only talks to Kiritan on your computer, through a token-protected local bridge. VS Code itself now underlines `print(...)` as *"Cannot find name 'print'"* while you type, which is a hard fact with no AI involved.

Verified in **your real VS Code**: the extension activated without a reload, connected, shared `hello.js` live, and delivered VS Code's real `print` error to Kiritan.

## What was built

| # | Task | Result |
|---|---|---|
| 2.1 | Bridge (`mentor/bridge.js`) | HTTP on **127.0.0.1 only**, with a 64-character random token in `~/.code-hero/bridge.json` (removed on quit). It refuses browsers (`Origin`), an unexpected `Host`, a missing or wrong token, non-JSON, and anything over 512 KB. It tracks connected and disconnected. It can only *receive* information: it can't read files or run commands. |
| 2.2 | Editor context in the brain | Questions, reviews and 🔁/🧾 use the **open VS Code file**, unsaved content, selection, problems and the last terminal command. Unsaved code is checked in a **temporary copy** (your file is never touched). Files outside CODE_HERO are only used when VS Code sends their content. Every field from VS Code is type- and size-checked. |
| 2.3 | Extension (`kiritan-vscode/`) | Shares after **2 s of no typing**, only when a fingerprint changed. **Never shared:** secret files, untitled files, non-coding terminal commands, or commands that look like they contain passwords. Status bar button with a menu, pause/resume, and a "Kiritan" output log of every share. Terminal output comes through VS Code's shell integration. |
| 2.4 | New requests | *Ask about selection*, *Explain this function* (teaches, doesn't rewrite, ends with a check question), *Review*, *Full review*, *Guided session* (preview), the 💡 *Explain problem*, and **automatic explanation of a failed terminal command** from its real output, once per error. |
| 2.5 | Window | "VS Code" badge, live Code tab (problem lines red, cursor line blue), and a 💡 problem chip with an Explain button. No AI runs until you click. The terminal version shows VS Code events too. |
| 2.6 | Instant underlines | `lessons/phase-1-javascript/jsconfig.json` (checkJs, Node only, no browser globals, each file separate) plus `@types/node`. |
| 2.7 | Local install | `kiritan-vscode/scripts/package.mjs` builds the `.vsix` with Windows' built-in zip, instead of `@vscode/vsce` and its roughly 50 packages. Installed with `code --install-extension`, into your extensions folder, with no marketplace. |

## Tests that passed

- **`npm test`: 62/62** (no GPU). New in Phase 2:
  - **Bridge security:** token required, browsers refused, wrong host refused, 413 for huge requests, 415, 405, 404, and it can't be reached from the network.
  - **Regression for "she didn't know which file was open":** a question uses the open VS Code file, its unsaved content, the selection and VS Code's problem. It does *not* use the most recently changed file, and the saved file is untouched.
  - **Terminal:** a failed `node hello.js` is explained from the exact output and points at line 6. It's not repeated, and success or non-errors are ignored.
  - **Explain:** teaching prompt, with line numbers from the function's real position. **Review** checks unsaved content. **Full review** uses Engineering mode. **Guided session** hides the solution. Outside files need their content. Unknown commands are refused.
  - The 💡 problem flow, connect/disconnect, and cleaning up bad input.
  - **Extension logic (6):** secret files blocked, diagnostics summary, change fingerprint, command allowlist (with quoted paths and PowerShell `&`), terminal output cleanup, finding the function around the cursor.
- **Real VS Code e2e: 8/8 checks.**
  - The extension connected.
  - The live file was shown, with *"· unsaved"*.
  - VS Code's *"line 6: Cannot find name 'print'"* reached Kiritan.
  - 3 problem lines were marked.
  - The Explain button sent the real message.
  - No window errors, a clean quit, and `bridge.json` was removed.
- **Phase 1 regression:** Stop e2e 14/14 and real-AI smoke e2e 12/12, with the extension connected during both runs.

## Bugs found during Phase 2

| Bug | Found by | Fixed |
|---|---|---|
| The terminal error's file wasn't found, because Node names the file twice and only the first mention was tried | Bridge test | ✓ tries every mention |
| The `.vsix` had `\` in its entry names (old .NET zip helper), so VS Code might not find `package.json` | Inspecting the package | ✓ entries are added with `/` |
| The command allowlist failed on quoted paths (`"C:\Program Files\nodejs\node.exe" x.js`) | Extension test | ✓ handles quotes and `&` |
| The e2e helper crashed when it connected before the page had loaded | Real VS Code e2e | ✓ retries while the page loads |

## Security and privacy design (why it's built this way)

- **Localhost + token + no browsers:** a website you visit can't talk to Kiritan, even though it's on your computer. Browsers always send `Origin`, and the `Host` check stops "DNS rebinding" tricks.
- **The bridge can only receive.** Even with the token, a program can't make Kiritan read arbitrary files or run commands. Running code stays limited to files in `lessons/`.
- **Allowlists beat denylists for terminal commands.** Only commands known to be about code are shared, so a new command that might print secrets isn't shared by accident.
- **Validate everything.** Even our own extension's data is type- and size-checked before use.

## PC load (real-AI smoke test, extension connected)

| Process | CPU | RAM |
|---|---|---|
| Kiritan window | avg 5%, peak 9% | avg 528 MB, peak 636 MB (+16 MB vs Phase 1) |
| VOICEVOX | avg 1% | avg 312 MB |
| Ollama runner | avg 5% | avg 885 MB |
| GPU | busy avg 40% | VRAM peak 4.4 / 6.0 GB |

The extension's traffic is one context message per pause in typing (only if something changed), plus a health check every 20 s.

## Acceptance criteria

| # | Criterion | Status |
|---|---|---|
| 1 | Bridge security (401 / 403 / 413) | ✅ tests |
| 2 | Shares only after a pause, only if changed, never secrets, size-limited | ✅ design + tests (see "Still to check") |
| 3 | Questions use the open VS Code file, unsaved content and selection | ✅ regression test + real VS Code |
| 4 | Failed terminal command explained from the real output, coding commands only, once | ✅ tests (see "Still to check") |
| 5 | All 5 extension commands produce the right request | ✅ tested with the exact requests the extension sends |
| 6 | VS Code problems shown with no AI; AI only on Explain | ✅ real VS Code e2e |
| 7 | Without VS Code, everything works as before | ✅ Phase 1 tests and e2e unchanged |
| 8 | Privacy controls: pause, a log of shares, terminal sharing switch | ✅ built (settings + menu + output log) |
| 9 | All Phase 1 tests pass | ✅ |
| 10 | Documentation + report | ✅ |

## Still to check (by hand, about 1 minute)

1. **The real terminal:** with Kiritan open, run `node lessons/phase-1-javascript/01-hello/hello.js` in **VS Code's terminal**. She should explain the real `ReferenceError` and highlight line 6. (My tools can't type into VS Code's terminal. The same request is tested automatically.)
2. **The commands from VS Code's menus:** right-click inside `greet` → *Kiritan: Explain this function*. (VS Code has no command line for running commands, so the identical requests are tested through the bridge.)

## Known limits

- **Guided sessions are a preview.** They plan and give step 1, but don't remember your steps yet. That's Phase 3.
- **Not every keystroke is shared,** by design (2 s pause + fingerprint). That's verified in code and tests, but not measured with real typing.
- **Cursor** isn't installed on this laptop. The same `.vsix` installs there (*Install from VSIX...*), but it hasn't been tested.
- **checkJs is strict about argument counts.** Task 4 (`greet()` with no name) will show *"Expected 1 arguments"*, which is a good hint toward default parameters.
- **Python and PHP files** are shared and explained, but only JavaScript is run or syntax-checked so far.

## What you should learn from this phase

1. **Client–server over HTTP** (`bridge.js` ↔ `extension.js`): two programs talking through requests and responses. It's the same idea as every web API you'll build.
2. **Authentication with a secret token,** compared safely with `timingSafeEqual`.
3. **Web security basics:** why `Origin` and `Host` checks stop websites from attacking local servers (CSRF and DNS rebinding). You'll meet these again in the backend stage.
4. **Debouncing** (wait until typing pauses) and **fingerprints** (hashes) to avoid repeating work. That's how real editors stay fast.
5. **Never trust input** (`normalizeEditorContext`), even from your own code.
6. **Static analysis vs. running code:** VS Code's checker finds `print` *without running*. `verify.js` finds it *by running*. Both are facts, and the AI explains them.
7. **Privacy by design:** allowlists, pause switches, and a visible log of everything shared.

**Matching your stage:** read `kiritan-vscode/lib.js` (small, pure functions). In the testing stage, add a case to `kiritan-vscode/test/lib.test.js`.

## Next: Phase 3, Teaching engine
Teach / Pair / Review / Debug modes, a hint ladder enforced in code, the 8-step teaching flow, check questions graded by code, and exercises with tests.
