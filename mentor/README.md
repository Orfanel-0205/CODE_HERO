# CODE HERO Mentor

Your free AI pair programmer: a **floating character (東北きりたん / Kiritan)** that stays on top of your screen. She reviews your code every time you save, shows you the exact line to fix, reads errors off your screen, and talks to you with her VOICEVOX voice.

- **Free:** Ollama (AI on your laptop), VOICEVOX (voice) and Windows OCR (screen reading). **Optional:** a free Groq key for a much stronger brain (see *Groq* below).
- **Private:** without a Groq key, nothing leaves your laptop. With one, your code and questions go to Groq, but **screen text and screenshots never do**.
- **Light:** the AI only works when you save, ask, or when screen watch finds a real error. Only one AI model is in memory at a time.
- **Writes code with you:** 🔧 Fix my code, ✍ Write it, 🧪 Write tests. You see a diff and accept or reject (see *Code with me* below).

## Start it

1. Make sure the **Ollama** app is running (the llama icon near your clock).
2. **Plug in your charger.** Laptop GPUs are much slower on battery.
3. Double-click **`Start-Mentor.cmd`** in the CODE_HERO folder.
   The first time, it downloads the window app (about 100 MB). It also starts VOICEVOX's voice engine in the background, so you don't need to open VOICEVOX yourself.
4. Kiritan says **"Kiritan is ready. Let's code!"**
5. Code as usual. Every time you **save (Ctrl + S)** a file in `lessons/` or `projects/`, she reviews it.

Prefer the terminal? Use **`Start-Mentor-Terminal.cmd`** instead. It has the same brain and voice, without the window.

## The window

| Part | What it does |
|---|---|
| **📘 Learning / 🛠 Engineering** | **Learning Mode** (default): hints, so you write the solution yourself. Long solution code is hidden. **Engineering Review Mode**: the full A–F senior review with complete improved code. |
| **🧾 Full review** | A full A–F review of your last file, **in any mode, any time**. It doesn't change your mode. |
| **⏹ Stop** (or **Esc**) | Appears while she's thinking or talking. Stops both right away and clears anything waiting. |
| Evidence bar | What *really* happened when she checked your code, like `✖ ReferenceError: print is not defined` or `✓ Ran with no errors` |
| 🛡 Fact check | Shows up when the fact-checker removed something the AI made up (see below) |
| **Review** tab | Her latest review: GOOD / FIX / HINT / TEST IT (Learning), or sections A–F (Engineering) |
| **Code** tab | Your whole file, with the problem line highlighted (an orange dot means there's a new highlight) |
| **Today** tab | What you've done today: reviews, bugs found, files and your day streak |
| Ask box | Type a question. She knows the last file you saved. Asking interrupts her if she's still talking. |
| 🎤 (or **Ctrl + Alt + Space**) | Talk instead of typing: press, speak, press again. Works offline (see *Voice* below). |
| ✍ **Code** | Opens the *Code with me* row: 🔧 **Fix my code** · ✍ **Write it** (what you typed in the Ask box, or the comment at your cursor) · 🧪 **Write tests** · 🏗 **Plan a project** · 📝 **Commit coach** |
| 🟢 **Live** feed | What you just wrote, named in technical terms ("Express route handler", "destructuring"). Hover for the meaning, click for a deeper explanation. |
| 👀 **Look** | She reads your screen once and explains it (great for error messages) |
| 🔁 **Review** | Review your last file again |
| ⚡ **Everyday / ★ Senior** | Fast mode, or a slower mode that thinks harder (with Groq: the same model thinks longer; without: needs `gpt-oss:20b`) |
| ☁ / model name next to each answer | Who really answered: ☁ Groq, or the model on your laptop |
| 📺 **Watch** | Screen watch on/off (see below) |
| **EN / JP** | She speaks English (with a Japanese accent) or Japanese |
| 🔊 | Voice on/off |
| Click **Kiritan** | Hide or show the panel. She stays on screen. |
| Click her **speech bubble** | Stop talking |
| **⏸ / ▶** and **1.0×** under her bubble | Pause/resume her, and change her talking speed (0.8×–1.6×, remembered) |
| Drag the **title bar**, or the **⠿** handle on her | Move the window. It remembers where you put it. |

## Four ways to learn with Kiritan (the mode bar)

| Mode | What happens |
|---|---|
| **📝 Review** | Reviews your code when you save (📘 Learning = hints, 🛠 Engineering = full A–F). The default. |
| **🎓 Teach** | One concept in **8 steps**: what it is → in simple words → why it exists → a small example → **in your code** → your turn → review your attempt → **a quiz**. Steps 1–4 and the quiz come from hand-written cards, and the quiz is **graded by code**. Only step 5 uses the AI. Start it by clicking a **"Your code uses"** chip, typing **teach me loops** in the Ask box, or VS Code → *Kiritan: Teach me this code*. |
| **🤝 Pair** | Build something together. Kiritan plans small steps, **you** write each one, *Check my step* gives feedback, and **you** decide when to press Next. In an exercise file, the lesson's own steps are used and **the tests decide** when a step works. At the end you write a test plan, and she reviews it. |
| **🐞 Debug** | Starts from a **real** error. Read it: you name the error type and the line, and that's graded by code. Then understand it (an error card), find the cause (hints), and fix it. She reruns your code, and "fixed" only appears if it **really runs**. Last, one note for next time. |

### 💡 The hint ladder (whenever you're stuck)

When a review finds a problem, or a test fails, a **Stuck on** panel appears with **💡 More help**:

| Level | You get | Enforced in code |
|---|---|---|
| 1 | A guiding question | No code at all |
| 2 | The concept | No code at all |
| 3 | Pseudocode (plain steps) | Anything that's real JavaScript is removed |
| 4 | Code with `___` blanks | Code blocks without blanks are removed |
| 5 | The full solution, explained | **Only after you've tried** (a changed save). Otherwise she asks you to confirm. |

Exercise hints are **hand-written** (instant, no AI). Other problems get AI hints, filtered to their level. Even a level-5 solution is run before you see it.

### 🧪 Exercises with tests

Lessons with an `exercise.json` have real tests: `01-hello` (your current lesson) and `02-scores` (arrays and loops).
- Tests run **every time you save**, or with **🧪 Run tests**. You can also run `node --test` in the lesson folder yourself.
- The first failing step becomes the **Stuck on** problem.
- **"It works" is only allowed when every test passes.** Crash-free code with wrong logic isn't proof any more.

### The code reader (no AI)

`analysis.js` reads your code's structure, so Kiritan knows which **concepts** you use (shown as chips) and can spot 6 beginner mistakes without running anything: calling something that doesn't exist (`print`), `=` inside `if`, `==`, using a function's result when it returns nothing, `<= length` loops, and changing a `const`.

## VS Code (or Cursor): Kiritan sees what you're working on

The **Kiritan extension** (`../kiritan-vscode`) tells her which file you have open, your **unsaved** changes, your selection, the cursor line, **VS Code's own error list**, and the output of coding commands you run in VS Code's terminal. It only talks to Kiritan on your computer.

- **"VS Code" badge** in her title bar: ● connected / ○ not connected.
- **Code tab, live:** your open file, with VS Code's problem lines marked in red and your cursor line in blue.
- **💡 Problem chip:** VS Code's real message, like *"line 6: Cannot find name 'print'"*. No AI is used until you click **Explain**.
- **Failed terminal commands:** run `node hello.js` in VS Code's terminal. If it crashes, she explains the *real* output, once per error.
- **🔁 Review / 🧾 Full review** in her window now review the file open in VS Code, including unsaved changes.
- **In VS Code** (the 🤖 Kiritan button at the bottom right, the right-click menu, or Ctrl+Shift+P → "Kiritan"): *Ask about the selected code* (Ctrl+Alt+K), *Explain this function*, *Review this file*, *Full engineering review*, *Start a guided session*, *Pause sharing*, and (v0.3.0) *Fix this*, *Write this for me*, *Write tests for this file*.
- **💡 lightbulb:** on a red underline, choose **"Kiritan: Fix this"**. A before/after diff opens with **Accept / Reject**.

Install it once (see `kiritan-vscode/README.md`), then reload VS Code (Ctrl+Shift+P → "Developer: Reload Window"):
```
cd kiritan-vscode
node scripts/package.mjs
code --install-extension dist/kiritan-vscode-0.3.0.vsix --force
```
**Privacy:**
- Secret files (`.env`, keys, credentials) are never shared.
- Only coding commands' output is shared.
- **Pause sharing** stops everything automatic.
- The extension's **Kiritan** output panel lists every share.

**Instant error underlines:** `lessons/phase-1-javascript/jsconfig.json` plus `@types/node` make VS Code underline mistakes like `print(...)` as you type. That's a real fact Kiritan receives, not an AI guess.

## How Kiritan checks facts (code verifies, AI explains)

On 2026-11-10 the small AI made up an error (`TypeError: ... reading 'print'`) and said "We've fixed the error... Great job!" when nothing was fixed. So now:

1. **Real checks first** (`verify.js`): every JavaScript file gets a syntax check, and files in `lessons/` are **run for up to 5 seconds**, so she sees the real error (`ReferenceError: print is not defined`). Files in `projects/` are never run automatically, because they might start servers or change data.
2. **The real results go to the AI** together with your code.
3. **Fact-checker** (`guards.js`): before you see or hear the answer, plain code removes:
   - error messages that aren't in your code's real output or on your screen
   - "it's fixed / it works now" claims, unless the code really ran with no errors
4. **Engineering reviews:** her suggested code is syntax-checked. If it's broken, she says so instead of presenting it as correct.

Limit: "ran with no errors" only proves it doesn't *crash*, not that the logic is right (an average of `NaN` runs fine!). Tests for your exercises arrive in Phase 3.

## Voice: talk to Kiritan (Phase 4)

**She talks in short sentences.** The first sentence starts as soon as it's ready, while the rest is still being made. Details stay on screen. **She never reads code aloud**: code blocks are skipped, and short names are said like a person would ("console dot log", "hello dot js").

**You can talk to her.** Press 🎤 or **Ctrl + Alt + Space** (works even while you're typing in VS Code), speak, then press again. She stops talking while you speak. Your voice is written down **on your laptop** and the recording is deleted right away. Nothing goes online.

| Say | What happens |
|---|---|
| "teach me loops" | Opens Teach mode on that concept |
| "run the tests" · "more help" / "I'm stuck" · "check my step" | Runs the tests · next hint · checks your current Pair step |
| "next step" · "go back" | Moves through Teach, Pair or Debug |
| "review my code" · "full review" · "look at my screen" · "debug this" | The same as the buttons |
| "pause" · "continue" · "stop" | Controls her voice |
| "teach mode" · "pair mode" · "review mode" | Switches mode |
| Anything else | Becomes a normal question |

Commands only count as a **whole** short sentence, so "why should I stop the loop?" is a question, not "stop". You can start with "Kiritan, ..." or end with "please".

**Two offline recognizers:**
- **Windows recognizer** (default, already on your PC): good for commands and short questions.
- **Whisper** (optional, more accurate for longer questions): `npm run setup:whisper` shows exactly what it would download (about 157 MB) and changes nothing. `npm run setup:whisper -- --yes` installs it into `tools/whisper` after checking both files' SHA-256. Delete that folder to remove it.

## Groq: the free cloud brain (Phase 4.5, optional)

The model on your laptop (gemma3:4b) is small. Groq runs much bigger open models (like `gpt-oss-120b`) very fast, on a **free plan with daily limits**.

1. Make a free account at **console.groq.com** → API Keys → create a key.
2. Copy `mentor/.env.example` to **`mentor/.env`**, and paste your key after `GROQ_API_KEY=`. **Never paste the key into a chat or commit it**: `.env` is in `.gitignore`.
3. Restart Kiritan. The status bar says *"☁ Main brain: Groq (gpt-oss-120b). Backup: gemma3:4b on this laptop."*

How it behaves:
- **Groq first, your laptop as backup.** No internet, free limit reached, a wrong key, or Groq being slow: the next answer comes from gemma3:4b by itself, and the window says why. Groq comes back by itself when the pause is over.
- **Screen text never goes to Groq.** 👀 Look and 📺 screen watch always use your laptop's model (fixed in code, not a setting).
- **Today tab:** *"☁ Groq today: 12 requests · 41K tokens · 988 of 1,000 requests left"*.
- The fact-checker checks Groq's answers too. Bigger models make fewer mistakes, but not zero.
- No key = everything works exactly like before, 100% local.

## Code with me (Phase 4.5)

Kiritan writes code **with** you: she writes, code checks it, and **you decide**.

| Ask | What she does |
|---|---|
| 🔧 **Fix my code** (or "fix this", or VS Code's 💡 "Kiritan: Fix this") | Fixes the real problems: VS Code's errors, the code reader's findings, failing tests |
| ✍ **Write it** (or "write it") | Writes what you typed in the Ask box, your selection, or the comment at your cursor (`// returns the biggest number in a list`) |
| 🧪 **Write tests** (or "write tests") | Writes `node:test` tests in a new `.test.js` file next to yours |
| ✍ **Write this step** (Pair mode) | Writes the current step of your plan. This is how you build from scratch: one step at a time. |

Then you see a **proposal card**: what changes (a diff), and what was **really checked**:
- every JS file is syntax-checked
- lesson exercises run their tests before and after ("0/6 → 6/6")
- lesson files are run
- new tests are run in a **temporary copy** of your folder
- project files are never run automatically

**✓ Accept** writes it (with VS Code connected, VS Code applies it, and Ctrl+Z undoes it). **✗ Reject** changes nothing. **↶ Undo** puts files back. Nothing changes before you accept. If your file changed after she wrote the proposal, she won't overwrite it. Say "accept" or "reject" by voice; a proposal that failed its checks needs the button.

**The lessons rule:** in `lessons/` she first asks *"Want a hint first, or should I write it?"*, because writing it yourself is how you learn. **Write it anyway** always works. In `projects/` she writes at full speed.

**Your QA job:** read every diff before accepting. Ask yourself what could break it, then use 🧪 Write tests.

## Senior build partner (Phase 4.6)

### 🟢 Live comments: learn the names of what you write
While you type in VS Code, after each short pause, Kiritan names what you just wrote **in technical terms**. The names appear in her Live feed and as faint text at the end of the line in VS Code:

```js
app.post("/api/products", async (req, res) => {     ← Express route handler (async): POST /api/products
  const { name, price } = req.body;                 ← object destructuring { name, price }
  await pool.query("INSERT ... '" + name + "'");    ← ⚠ SQL built from strings: SQL injection risk
```

- **Plain code reads your code, not AI**, so it's instant, free, works offline, and never names something that isn't there.
- Every name has a one-line meaning: hover over it. **Click** one for an in-depth explanation of that line.
- The first time you open a file you get one summary line, after that only what's **new**. Half-typed code is skipped.
- It also flags **SQL injection**: SQL glued together from strings, instead of `$1` placeholders.
- To turn the VS Code text off: Settings → `kiritan.liveComments`.

### 🏗 Plan a project, then build it step by step
1. Type your idea in the Ask box, for example *"a shopping API with products and orders, using PostgreSQL"*, then click **🏗 Plan a project**. In VS Code: *Kiritan: Plan a project*.
2. You get a **plan card**: summary, stack, **file tree**, **database schema** (run in PostgreSQL first, see below), **API endpoints** and 4–8 **steps**. Nothing is written yet.
3. **🏗 Start building** saves `PLAN.md` (accept it like any change) and opens **Pair mode** with those steps.
4. **🏗 Build this step** (or say "build this step") writes that step's files and folders as one proposal:
   - **📖 teaching notes** under each file, with the technical names and what they do
   - **📦 the packages to install** (you run `npm install` yourself)
   - **▶ how to try it**
   - real checks: JS syntax, valid JSON, SQL run in PostgreSQL
5. Read, accept, try it, commit, press **Next step →**.

New projects go in `CODE_HERO/projects/<name>`. If your own project is open in VS Code (outside CODE_HERO), the plan is made **inside** that project, and VS Code applies every change.

### 🐘 PostgreSQL: SQL checked before you see it
You already have **PostgreSQL 18** running, and **pgAdmin 4** to look at it. Kiritan checks every migration in a separate test database, inside a **transaction that is always rolled back** (PostgreSQL can even undo `CREATE TABLE`), so nothing is ever left behind. Earlier migrations run first, so `002` can use the tables `001` created. Errors point at the exact line.

**One-time setup (about 3 minutes):**
1. Open **pgAdmin 4** and open a Query Tool on the `postgres` database, either way:
   - **Server tree:** the top icon on the left → Servers → PostgreSQL 18 (enter the password you chose when installing PostgreSQL) → Databases → right-click **postgres** → **Query Tool**.
   - **Query Tool Workspace** (the cylinder icon on the left, in newer pgAdmin versions): pick your server under *Existing Server*, or fill in Server Name (anything), Host `localhost`, Port `5432`, Database `postgres`, User `postgres` and the same password → **Connect & Open Query Tool**.
2. Run these **one at a time**: select a line and press **F5**. (`CREATE DATABASE` can't run together with other statements.) Pick your own password, letters and numbers only:
   ```sql
   CREATE ROLE kiritan_checker LOGIN PASSWORD 'pick-a-password';
   ```
   ```sql
   CREATE DATABASE kiritan_sandbox OWNER kiritan_checker;
   ```
3. In **`mentor/.env`** (not `.env.example`!) add one line with your password:
   `KIRITAN_DATABASE_URL=postgres://kiritan_checker:pick-a-password@localhost:5432/kiritan_sandbox`
4. Restart Kiritan. The Today tab shows *"🐘 SQL checks: kiritan_sandbox as kiritan_checker (PostgreSQL 18.x)"*.

Why a separate user? **Least privilege.** `kiritan_checker` isn't a superuser and only owns its sandbox. Your projects should do the same: give each app its own database and its own user, and keep the password in that project's `.env`.

### 📝 Commit coach: Git habits on your real work
Click **📝 Commit coach** (or say "commit coach"). Kiritan shows:
- what changed, file by file
- **safety warnings, found by code**: a `.env` that would be committed, a key or password inside your changes (file and line only, never the secret), `node_modules` not ignored
- a **commit message** in the style real teams use (`feat: add products route`), and why it's a good one
- **the exact commands to run yourself** (`git add ...`, `git commit -m "..."`). No commit command until the warnings are fixed.

Kiritan only **reads** Git (`status`, `diff`, `log`). She never runs `add`, `commit` or `push`: you do, so the habit sticks. Secrets are removed from the diff before anything goes to the AI. Missing `.gitignore` lines are proposed as a change you accept. Not a repository yet? She explains Git and shows `git init`. After you accept a change, she reminds you to commit, at most every 10 minutes.

### 🔑 Secrets stay on your laptop (M0)
All of this is done by code (`privacy.js`), not by the AI:
- **AI requests (Groq and Ollama):** keys and passwords become one-way placeholders like `⟦REDACTED:groq-key#1⟧` before anything is sent. The same secret keeps the same placeholder within one request, and a value found anywhere in a request is hidden everywhere in it. Nothing maps a placeholder back to a value.
- **A proposal that contains a placeholder is blocked:** no Accept button (not even "anyway"), and it's never sent to VS Code. **🔑 Move it to .env** rewrites the code to `process.env.NAME` and adds `NAME=your-key-here` to the project's `.env.example`. You type the real value into `.env` yourself; Kiritan never writes `.env`. Start it with `node --env-file=.env server.js`.
- **Warnings:** a hard-coded key or password shows as a 🔑 live comment and as a 🔑 note on reviews (line only, never the value).
- **Saved to disk:** logs, `activity.jsonl`, `teaching.json`, `errors.log` and error popups hide secrets. Your home folder is written as `~`, except in `teaching.json`, which needs the real paths. Provider error text is cleaned too.
- **Your own `mentor/.env`:** its exact key and password values are hidden everywhere, whatever their format.
- **Before every commit:** `npm.cmd --prefix mentor run secrets:scan` (and the pre-commit hook) check the **staged** files, including UTF-16 files, and list any file they couldn't read.

**Limits (detection by patterns reduces risk, it never removes it):** unknown key formats, a password that appears **only** in a plain sentence, secrets split or encoded (base64), and text in images aren't recognized. Your home path can still reach the AI inside terminal output or error text. Replacing it would silently change real paths in your code, so it's left as is. The real defense is keeping secrets in `.env`.

### 🔒 The sandbox: where code runs (M0)
Your lesson files, exercise tests, Kiritan's own suggested code and Code-with-me tests all run **only inside Kiritan's sandbox**:
- a fresh folder per run in `%LOCALAPPDATA%\CODE_HERO\sandbox\` (only you and SYSTEM can open it)
- only the files it needs, copied in (never `.env` or keys, and a link that points outside is refused); nothing is copied back
- no reading or writing your other files, no starting programs, and no network from JavaScript
- a minimal environment (your keys aren't in it), a time limit, a 1 MB output cap and memory limits

**If the sandbox can't be set up, nothing runs at all.** The Today tab says why in red. Syntax checks still happen, because they only read code.

**Results are "reported by the sandboxed run".** The code being tested runs in the same process as its tests and could print anything, so Kiritan never calls a result "verified". **Tests the AI wrote never prove the code works**; only your lesson's hand-written tests can.

**What it is and isn't:** Node's permission model is a **seat belt** (Node's own word) that stops accidents, not a security boundary. The network block is accident prevention, not isolation. `os.userInfo()` can still read your Windows user name. A very fast memory spike can go past the limit for about a second. A real boundary (Windows AppContainer + Job Object) is planned as tier T3. AI-generated **Python is never run**.

**Optional T2, a firewall rule (set up on this laptop):** the sandbox runs its own copy of `node.exe` (`mentor/sandbox/bin/`, re-copied after Node updates), and two Windows Firewall rules block network traffic for **that copy only**. Your normal Node.js isn't affected.
- Measured: internet connections are **blocked**, but **localhost and DNS through Windows are not**.
- When T2 is set up, the self-test checks the rules at every start and fails closed if they're gone.

| Command (PowerShell, from CODE_HERO) | What it does |
|---|---|
| `npm.cmd --prefix mentor run sandbox:firewall` | Status: the copy, firewall on, both rules |
| `npm.cmd --prefix mentor run sandbox:firewall -- setup --yes` | Set it up (one UAC prompt); without `--yes` it only explains |
| `npm.cmd --prefix mentor run sandbox:firewall -- measure` | What the rules really block right now |
| `npm.cmd --prefix mentor run sandbox:firewall -- remove --yes` | Undo (one UAC prompt); the sandbox goes back to T1 |

**The whole picture** (what's protected, how each protection works, all Windows limitations, and what is NOT protected) is in [docs/security.md](docs/security.md). Daily logs older than 90 days are deleted automatically, and each deletion is recorded in the audit log first.

### 🛡 The audit log: what Kiritan did, tamper-evident (M0)
Kiritan keeps a signed record of what she does in `mentor/logs/audit/`: AI requests (who answered and how many secrets were hidden, never the question), proposals (created, refused, accepted, rejected, undone, moved to .env), code she ran, SQL checks, start and stop.

**Detection, not prevention.** It doesn't stop anything. It makes changes **visible**:
- Each record is signed (HMAC-SHA256) and chained to the one before it.
- The secret key and an "anchor" (the newest record) live in `%APPDATA%\CODE_HERO\audit-secure\`. Kiritan creates that folder the first time she starts, with Windows permissions for you and SYSTEM only.
- An edited, inserted, deleted or cut-off record, a replaced file, or a removed old file shows up as a **red line in the Today tab** and a message when Kiritan starts.

**After a failed check, nothing is fixed automatically.** Recording pauses and the anchor stays as it was. When you understand what happened, start a new chain on purpose: `npm.cmd --prefix mentor run audit:reset -- --reason "what happened"`. It keeps the broken files in `audit/broken-<time>/` and records your reason.

| Command (PowerShell, from CODE_HERO) | What it does |
|---|---|
| `npm.cmd --prefix mentor run audit:verify` | Checks the whole chain. Exit 0 = fine, 1 = FAILED, 2 = can't check (key missing or unreadable). Changes nothing. |
| `npm.cmd --prefix mentor run audit:anchor` | Adds the newest record to `mentor/docs/audit-witness.md`. **Commit that file.** Even someone with the key can't then rewrite earlier history without `audit:verify` failing. |
| `npm.cmd --prefix mentor run audit:reset -- --reason "..."` | Only after a failed check: keeps the broken files and starts a new chain. |
| `npm.cmd --prefix mentor run audit:acl` | Puts the restrictive permissions back if the Today tab says they were widened. |

**Limits:** a program running as **you** can read the key and re-sign everything; permissions stop other Windows accounts, not your own programs. The witness file is the protection against that, for everything before its last line. Files are rotated at 5 MB and kept 12 months; every prune is recorded first and leaves a tombstone.

## Tests and benchmark (for developers)

| Command | What it does |
|---|---|
| `npm test` | 255 automated tests (one real-PostgreSQL test runs only when `MENTOR_TEST_DATABASE_URL` is set), with no Ollama or GPU needed (fake Ollama). They cover the queue, Stop, fact checks, the `print` regression, bridge security, VS Code context, the code reader, **curriculum content (every example and answer is run)**, exercises (reference solutions must pass), the hint ladder, the Teach, Pair and Debug modes, **speech cleanup and the sentence pipeline, spoken commands, the real Windows recognizer**, and **Groq routing, privacy, fallbacks and key safety, plus Code with me**, and **live comments, the planner and build steps, the SQL checker's safety rules, and the Git coach on real temporary repositories**, **secret handling (placeholders in every AI request, blocked proposals, scrubbed logs) and the staged-file scanner**, and **the audit log (every tampering case, crashes, rotation, retention, two writers at once, real Windows permissions, the CLI)**, **the sandbox (real sandboxed runs: every forbidden action, junctions, memory and loop limits, failing closed)** (a fake Groq, so no key or quota is used). |
| `npm run test:e2e` | Opens the real window: Stop (fake AI), Teach/Pair/Debug plus hints (fake AI), a smoke test (real AI and voice) with CPU, RAM and GPU measured, **voice** (a fake microphone says "teach me loops"; pause, speed and Stop are checked), **cloud** (fake Groq: label, usage, fallback), **code** (fix → diff → Accept → Undo; the lessons rule; a blocked proposal → Move it to .env), **build** (live comments over the real bridge; plan → PLAN.md → build a step → files on disk; Commit coach) and **audit** (the Today line; a tampered log shows red and nothing is re-anchored; widened permissions) and **sandbox** (the self-test line; a blocked write; fail closed: nothing runs). Close Kiritan first. Window tests never use your real Groq key. |
| `node tests/e2e/vscode.e2e.mjs` | Your **real VS Code** with the installed extension: connection, live file, VS Code's problems, the Explain button. It uses its own throwaway copy of the `print` bug, never your `hello.js`. |
| `npm run bench` | Scores every installed model on 13 real Kiritan tasks. Results go to `bench/results/`. Nothing is downloaded. |
| `npm run bench -- --runs 3 groq:openai/gpt-oss-120b groq:openai/gpt-oss-20b gemma3:4b` | The same, including Groq models (needs your key; about 39 requests per Groq model from today's free limit) |

## Screen watch (📺)

When it's on, every 60 seconds and **only while VS Code or a terminal is in front**:

1. Windows OCR reads the text on your screen. It's skipped when the screen barely changed, and the image is deleted right away.
2. Plain code (`errors.js`) looks for real error messages like `TypeError:`, `Traceback`, `npm ERR!` or failing tests. **No AI in this step, so it never imagines errors.**
3. Only when it finds a **new** error does Kiritan explain it, using the real error text.

Why not let the AI look at the screen directly? We tested that, and the small vision model "saw" errors on clean screens and even invented error messages. Plain code is more reliable for spotting errors, and the AI is better at explaining them. That's a real senior-dev lesson: **use AI only for the parts that need it.**

## Be a good QA: double-check your mentor

The small local AI is helpful but **not always right**. In testing it caught real bugs, but sometimes described the cause slightly wrong, and once it gave away a lesson answer. Treat its feedback like a teammate's opinion: run your code and check. When something doesn't make sense, ask Claude when you can, or a senior at your internship.

## How it works

```
 You save a file ─┐
 You ask / Look ──┼─► core.js (the brain: one job at a time)
 Screen watch ────┘        │
   (screen.js: OCR,        ├─ prompts.js builds the instructions (your code + lesson + level)
    errors.js: patterns)   ├─ ai.js asks Ollama (gemma3:4b) on your laptop
                           └─ logs/ saves what happened (for the Today tab)
                                   │
              ┌────────────────────┴────────────────────┐
     app/ (floating window)                    index.js (terminal)
     main.js + renderer.js                      voice.js
     voicevox.js → Kiritan's voice, and she bounces in time with it
```

| File | Job |
|---|---|
| `core.js` | The brain: watches files, the priority job queue with Stop, screen watch, activity log |
| `teaching.js` | The Teacher: Teach / Pair / Debug modes and the hint ladder (saved in `logs/teaching.json`) |
| `hints.js` | Hint levels 1–5, enforced in code |
| `analysis.js` | The code reader (acorn): concepts and beginner mistakes |
| `curriculum.js`, `curriculum/` | Hand-written concept cards, check questions and error cards |
| `exercises.js`, `exercise-reporter.mjs` | Runs a lesson's tests and reads the results (`lessons/_kit/kit.js` is the tests' helper) |
| `bridge.js` | The local, token-protected connection the VS Code extension talks to |
| `verify.js` | Real checks: syntax check, and running lesson files (or your unsaved copy) with a time limit |
| `guards.js` | The fact-checker, plus hiding solutions in Learning Mode |
| `ai.js` | Talks to Ollama (and can be cancelled) |
| `cloud.js` | Talks to Groq (optional): streaming, limits, errors. The key stays inside this file's code, never in `process.env`. |
| `cowork.js` | Code with me: requests, the lessons rule, checking proposals, Accept / Reject / Undo |
| `diff.js` | The line-by-line diff shown on proposal cards |
| `live.js` | Live comments: names what you write (acorn, no AI), with plain-English meanings and the SQL injection check |
| `planner.js` | Plan a project: file tree, schema, endpoints and steps, then Pair mode |
| `db.js` | PostgreSQL checks in `kiritan_sandbox`, always rolled back (uses the `pg` package) |
| `gitcoach.js` | The Git coach: read-only Git, secret detection, commit messages |
| `privacy.js` | The one place for finding and hiding secrets: patterns, placeholders for AI requests, redaction for logs, "Move it to .env" |
| `secret-scan.js`, `scripts/scan-secrets.mjs` | The staged-file secret scan used by `npm run secrets:scan` and `.githooks/pre-commit` |
| `audit.js`, `scripts/audit.mjs` | The audit log: signed, chained records, the anchor, rotation, retention, the lock, Windows permissions, and the `audit:*` commands |
| `sandbox.js`, `sandbox/no-network.cjs`, `sandbox/firewall.js` | The sandbox (tier T1, M0 Steps 4–5; optional T2 firewall rules, Step 6): a fresh folder per run, Node's permission model (a seat belt, not a security boundary), network modules and signals blocked (accident prevention), limits, and a self-test that fails closed. Every code run goes through it. |
| `prompts.js` | The mentor's instructions. Edit these to change how she teaches. |
| `voicevox.js` | Kiritan's voice: starts the engine and turns text into speech |
| `speech.js` | How she speaks: cleans text (never code), splits it into sentences, and makes audio sentence by sentence |
| `voice-input.js` | Writes down what you say, offline (Windows recognizer or Whisper) |
| `voice-commands.js` | Spoken commands like "run the tests", recognized by plain code |
| `scripts/setup-whisper.mjs` | Optional Whisper install (shows the plan first, checks hashes) |
| `voice.js` | Voice for the terminal version (VOICEVOX or the Windows voice) |
| `screen.js` | Screenshots and Windows OCR |
| `errors.js` | Error patterns for screen watch |
| `app/` | The floating window (Electron): `main.js`, `preload.cjs`, `index.html`, `style.css`, `renderer.js` |
| `index.js` | The terminal version (keys: `x` stop, `e` Learning/Engineering, `f` full review, `h` help) |
| `config.json` | Your settings |
| `tests/`, `bench/` | Automated tests and the model benchmark |
| `docs/` | `PLAN.md` (the roadmap) and the phase reports |

## Settings (`config.json`)

| Setting | Meaning |
|---|---|
| `everydayModel`, `seniorModel`, `visionModel` | Which Ollama models to use. Benchmarked default: `gemma3:4b`. Fast mode: `"everydayModel": "qwen3:1.7b"` is twice as fast but less honest in tests (the fact-checker still protects you). See `docs/phase-1-report.md`. |
| `reviewMode` | Starting mode: `"learning"` or `"engineering"` |
| `verify.runLessonFiles` | `true` = run files in `lessons/` (up to `verify.timeoutSeconds`) to see real errors |
| `vscode.enabled` | `true` = open the local bridge so the VS Code extension can connect |
| `vscode.explainTerminalErrors` | `true` = explain a failed `node ...` from VS Code's terminal automatically (pauses with auto-review) |
| `engineeringContextSize` | How much text the AI can read in a full review (bigger uses more VRAM) |
| `watchFolders` | Folders to watch (inside CODE_HERO) |
| `characterName` | Her name in the window and the prompts |
| `voiceEngine` | `"voicevox"` (character voice) or `"windows"` |
| `voiceLanguage` | `"english"` or `"japanese"` (also the EN/JP button) |
| `voicevox.speakerId` | Which VOICEVOX voice. Kiritan is `108`. |
| `voicevox.speakerUuid` | Which character's picture to show (Kiritan: `1bd6b32b-d650-4072-bbe5-1d0ef4aaa28b`) |
| `voicevox.speed` | Starting talking speed. The speed button under her bubble overrides it (saved in `cache/settings.json`). |
| `voicevox.useGpu` | `true` = fast voice (about 0.4 s per sentence) |
| `voiceInput.engine` | `"auto"` (Whisper if installed, otherwise Windows), `"windows"`, `"whisper"` or `"off"` |
| `voiceInput.hotkey` | The talk hotkey, default `"Control+Alt+Space"`. Set `null` for no hotkey. |
| `voiceInput.maxSeconds` | Longest recording (default 15) |
| `cloud.enabled` | `true` = use Groq when `mentor/.env` has a key (`false` = always local) |
| `cloud.model` | Which Groq model (default `openai/gpt-oss-120b`; the benchmark decides) |
| `cloud.reasoningEffort` | `"low"` (fast), `"medium"` or `"high"`. Senior mode always uses `"high"`. |
| `cloud.timeoutSeconds` | How long to wait for Groq before answering locally (default 60) |
| `KIRITAN_DATABASE_URL` (in `mentor/.env`, not config.json) | The SQL checks' test database (see *PostgreSQL* above). Without it, SQL is marked "not checked". |
| `screenWatch.everySeconds` | How often screen watch looks |
| `screenWatch.apps` | Which apps count as "coding" (process names) |
| `hideFromScreenshots` | `true` hides the mentor from screenshots and screen sharing, so the AI sees your code instead of her. Set `false` to share her on a call. |

To switch characters: open VOICEVOX, pick a character, and set `speakerId` and `speakerUuid` (list them at http://127.0.0.1:50021/speakers while the engine runs). Delete `mentor/cache/` so the new picture loads.

## Character voice rules

Kiritan's voice is free for personal **and** commercial use, as long as you credit **"VOICEVOX:東北きりたん"**. The window always shows that credit. Her picture comes from your own VOICEVOX app and isn't saved in your project. If you ever sell this app, read the full rules at https://zunko.jp/con_ongen_kiyaku.html first.

## Problems?

| Problem | Fix |
|---|---|
| Nothing happens when I start it | Start it with `Start-Mentor.cmd`, not `electron .` from a VS Code terminal. VS Code can set `ELECTRON_RUN_AS_NODE`, and the .cmd file clears it. |
| "Can't reach Ollama" | Open the Ollama app, then start the mentor again. |
| She uses the Windows voice | VOICEVOX wasn't found or didn't start. Check it's installed, or set `voicevox.enginePath`. |
| The first answer is slow | Normal. The model is loading. After that, reviews take about 5–20 seconds. |
| "Not enough memory" | Close big apps, or go back to Everyday mode. |
| 🎤 is grey | Windows' English speech recognizer isn't installed: Settings → Time & language → Speech → add English (United States). |
| She doesn't understand me | Speak a bit slower and closer to the mic, and use the command words above. For longer questions, install Whisper (`npm run setup:whisper`). |
| "The Groq key isn't valid" | Check `mentor/.env`: one line, `GROQ_API_KEY=gsk_...`, no quotes or spaces. Then restart Kiritan. |
| Answers say "came from gemma3:4b on your laptop" | Groq's free limit or the internet. Normal: Groq comes back by itself (the Today tab shows when). |
| No "Kiritan: Fix this" in VS Code | Reload VS Code once after installing the extension (Ctrl+Shift+P → "Developer: Reload Window"). |
| "🐘 SQL checks are off: the password ... doesn't match" | The password in `KIRITAN_DATABASE_URL` must be the one you used in `CREATE ROLE`. Letters and numbers only. |
| "the kiritan_sandbox database doesn't exist yet" | Run step 2 of the PostgreSQL setup in pgAdmin, one statement at a time. |
| pgAdmin: "CREATE DATABASE cannot run inside a transaction block" (SQL state 25001) | Both lines ran together as one transaction, so neither happened. Highlight **only one line**, press F5, then the other. Still failing alone? Turn on **Auto commit** (the dropdown next to ▶). |
| No live comments | The file must be JavaScript, and the code must be complete enough to read (half-typed code is skipped until you pause). |
| No review after saving | Check the file is inside `lessons/` or `projects/` and has real code, not just comments. |

## Your future upgrades

You'll grow this app as you learn. It's your portfolio project.

- **JavaScript phase:** read `errors.js` and `prompts.js`, then change the prompts or add an error pattern.
- **React phase:** rebuild the window's screen (`renderer.js`) in React.
- **Backend phase:** store your activity in a real database instead of `logs/activity.jsonl`.
- **Testing phase:** write tests for `errors.js` and `prompts.js` (`parseSections`). Perfect QA practice.
- **Mobile phase:** a phone app to read your reviews and streak.
- **Business phase:** polish it for other students. Now it's a product.
