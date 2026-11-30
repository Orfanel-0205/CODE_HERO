# Kiritan for VS Code

Connects VS Code (or Cursor) to your **local** Kiritan mentor, so she knows what you're working on instead of guessing.
It only talks to Kiritan on your own computer (127.0.0.1). Nothing goes to the internet.

## What it shares

| What | When |
|---|---|
| The open file (including **unsaved** changes), language, cursor line, selection | After you stop typing for 2 seconds, **only if something changed**. Never every keystroke. |
| VS Code's problems (errors and warnings) for that file | Same |
| Output of **coding commands** you run in VS Code's terminal (`node`, `npm`, `npx`, `python`, `php`...) | When the command finishes. Kiritan only explains it if it **failed with a real error**. |

**Never shared:**
- secret files (`.env`, `*.pem`, `*.key`, `id_rsa`, `credentials.json`, `.ssh/`, `.aws/`, and files with "password" in the name)
- untitled files
- files over 60 KB (only the name is sent)
- any other terminal command (git, ssh, curl...), or a command that looks like it contains a password or token

The **Kiritan** output panel logs every share, so you can always check what was sent.

**Kiritan forgets the previous file (v0.5.0).** When you switch to a file that isn't shared (a secret file, an untitled file), close every editor, delete the open file, or pause sharing, the extension says so, with **no path and no content**. Kiritan then stops using the file you had before. Before 0.5.0, nothing was sent in those cases, so the old file stayed in use. When the window closes, it says there's no editor any more.

**Several VS Code windows (v0.5.0).** Each window has its own random session id (a new one after a reload) and numbers its messages, so Kiritan tells windows apart and ignores old or repeated messages. Each window also says when it gains or loses focus. Kiritan uses the window you were in last; clicking into Kiritan's own window doesn't change that. When that window closes, Kiritan uses no file until you click into a VS Code window.

## Commands

Open them from the status bar button (**🤖 Kiritan**, bottom right), the right-click menu, or the Command Palette (Ctrl+Shift+P → "Kiritan").

| Command | What happens |
|---|---|
| **Ask about the selected code** (Ctrl+Alt+K) | Type a question. Kiritan answers using your selection and the whole file. |
| **Explain this function** | Put the cursor inside a function. She **teaches** what it does and which concepts it uses, then asks you one question. |
| **Teach me this code (8 steps)** | Select code (or put the cursor in a function). Kiritan finds its most specific concept and opens **Teach mode**: 8 steps ending in a quiz graded by code. (v0.2.0) |
| **Review this file** | A review in her current mode (Learning = hints) |
| **Full engineering review (A–F)** | The complete senior review with improved code, in any mode |
| **Start a guided session** | Say what you want to build. Kiritan opens **Pair mode**: small steps, you write each one, she checks, and you click Next. In an exercise file, the lesson's steps and tests are used. |
| **Pause / resume sharing** | Stops all automatic sharing (Kiritan is told once to forget the current file, with no path or content). Commands you click still send what you chose. |
| **Fix this** (also the 💡 lightbulb on a red underline) | Kiritan writes a fix. A before/after diff opens with **Accept / Reject**. (v0.3.0) |
| **Write this for me** | Writes what your selection or the comment at your cursor describes (or asks you what to write). (v0.3.0) |
| **Write tests for this file** | Writes `node:test` tests in a new file, after running them in a temporary copy. (v0.3.0) |
| **Plan a project** | Type your idea. Kiritan plans the file tree, database (PostgreSQL), endpoints and steps, then builds it with you step by step in her window. (v0.4.0) |
| **Commit coach** | What changed, Git safety warnings (secrets, `.env`), a good commit message, and the commands to run yourself. (v0.4.0) |

**Live comments (v0.4.0):** while you type, faint text at the end of the line names what you wrote, like `← Express route handler: POST /api/products`. Warnings (like SQL injection risks) are shown in the warning color. Comments fade after 2 minutes. To turn them off, set `kiritan.liveComments` to false.

**Code with me rules (v0.3.0):**
- Only this extension edits files, and only after you press **Accept** (here or in Kiritan's window).
- Edits stay inside the folder open in VS Code, never touch secret files, and apply as **one edit: Ctrl+Z undoes it**. Changes aren't saved for you; save when you're happy.
- If the file changed after Kiritan wrote her proposal, it's not applied.
- In `lessons/`, Kiritan first asks "Hint first, or write it anyway?".

The status bar shows 🤖 when connected, a disconnected icon when Kiritan isn't running, and ⏸ when paused.

## Settings

`kiritan.shareContext`, `kiritan.shareTerminalOutput`, `kiritan.debounceMs` (default 2000), `kiritan.maxFileKB` (default 60) and `kiritan.liveComments` (default true).

## How it connects

Kiritan writes `~/.code-hero/bridge.json` (a port and a secret token) when she starts. The extension reads it and sends requests to `127.0.0.1` with that token. Kiritan refuses requests from web browsers, requests without the token, and oversized requests. For Code with me, the extension keeps one waiting request open (`GET /events`) to receive proposals, and reports your decision with `POST /proposal`. Kiritan never connects to VS Code on her own.

**Protocol 2 (v0.5.0).** Every request carries the window's session id (`X-Kiritan-Session`). The editor, focus and terminal messages also carry `protocol: 2`, the session and a number (`seq`), and they're sent one at a time, so they arrive in order. Kiritan checks each shared file before using it: the `file://` URI must name exactly that path, and the content must match its SHA-256 and size. The selection and cursor must also be inside the content. The older 0.4.0 extension keeps working with this Kiritan until a 0.5.0 window connects; after that it's ignored until Kiritan restarts.

## Install (local, no marketplace)

From the `kiritan-vscode` folder:

```
node scripts/package.mjs
code --install-extension dist/kiritan-vscode-0.5.0.vsix --force
```
Then reload VS Code once (Ctrl+Shift+P → "Developer: Reload Window").

For **Cursor**: Extensions panel → "..." → *Install from VSIX...* → pick the same file.

## Tests

`node --test test/lib.test.js` covers the privacy filters, problem summaries, change detection, terminal cleanup and finding the function around the cursor. The flow from extension to Kiritan is tested in `mentor/tests/bridge.test.js`.
