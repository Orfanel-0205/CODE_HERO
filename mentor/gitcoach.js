// The Git coach (Phase 4.6): learn Git habits on your real work.
//
//   📝 Commit coach → what changed, safety warnings, a good commit message, and the exact commands.
//
// Rules (each has a test):
//   - Kiritan only runs READ-ONLY Git commands (rev-parse, status, diff, log, check-ignore, ls-files).
//     YOU run git add / git commit yourself: that's how the habit sticks.
//   - Secrets are found by plain code BEFORE anything else: .env files that would be committed, keys
//     and passwords in the changes. Warnings show the file and line, never the secret itself.
//   - Secrets are removed from the diff before it's sent to the AI for a message suggestion.

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import * as prompts from "./prompts.js";
import { scanSecrets, redactSecrets as hideSecrets, withArticle } from "./privacy.js";

const READ_ONLY = new Set(["rev-parse", "status", "diff", "log", "check-ignore", "ls-files"]);

// M0 Step 2: the Git coach uses privacy.js, the ONE place for secret patterns (the scanner, logs and AI
// requests use the same rules, so a secret caught in one place is caught in all of them).

/** Finds secrets in text. Returns [{ name, line }]: never the secret itself. */
export function findSecrets(text) {
  return scanSecrets(text).map((s) => ({ name: withArticle(s.label), line: s.line }));
}

/** The same text with every secret replaced, so it can be shown or sent to the AI. */
export function redactSecrets(text) {
  return hideSecrets(text).text;
}

/** Runs a READ-ONLY git command. Anything else is refused (Kiritan never changes your repository). */
export function git(args, cwd, { timeoutMs = 5000 } = {}) {
  if (!READ_ONLY.has(args[0])) return Promise.reject(new Error(`Kiritan only runs read-only git commands (not "git ${args[0]}")`));
  return new Promise((resolve) => {
    execFile("git", ["-c", "core.quotepath=off", ...args], { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err?.code ?? 0, out: String(stdout), err: String(stderr) });
    });
  });
}

/** "## main...origin/main [ahead 1]" + " M src/a.js" lines → { branch, files: [{ status, path }] } */
export function parseStatus(porcelain) {
  const lines = String(porcelain).split("\n").filter(Boolean);
  const head = lines[0]?.startsWith("## ") ? lines.shift().slice(3) : "";
  const branch = head.replace(/^No commits yet on /, "").split("...")[0].trim();
  const files = lines.map((l) => {
    const code = l.slice(0, 2);
    const file = l.slice(3).replace(/^"|"$/g, "").split(" -> ").pop();
    const status = code === "??" ? "new (untracked)" : code.includes("A") ? "added" : code.includes("D") ? "deleted" : code.includes("R") ? "renamed" : "modified";
    return { status, staged: code[0] !== " " && code[0] !== "?", path: file };
  });
  return { branch, firstCommit: head.startsWith("No commits yet"), files };
}

export class GitCoach {
  constructor(mentor) {
    this.mentor = mentor;
    this.last = null;
    this.lastNudge = 0;
    mentor.gitCoach = this;
    // After you accept a change: a gentle reminder to commit (at most every 10 minutes).
    mentor.on("proposal", (p) => { if (p?.status === "applied") this.nudge(); });
  }

  handle(action) {
    if (action === "check") return this.check();
    throw new Error(`Unknown Git coach action: ${action}`);
  }

  /**
   * The folder to coach: the Pair session's project, else the folder of the "git" recipe's file (M2 Step 3, from
   * WorkContext: the active window's live file, else the one saved this session). Never another repository.
   */
  folder() {
    const m = this.mentor;
    const pair = m.teacher?.state?.pair;
    if (pair?.root) return pair.root;
    const bundle = m.contextFor("git");
    m.lastContext = m.describeBundle(bundle);
    const file = bundle.file?.file ?? null;
    return file ? path.dirname(file) : null;
  }

  check() {
    const folder = this.folder();
    if (!folder) {
      this.mentor.info("· Open or save a file in your project first, so I know which repository to look at.", "warn");
      return { ok: false };
    }
    this.mentor.enqueue({ type: "task", run: (signal) => this.run(folder, signal) });
    return { ok: true };
  }

  async run(folder, signal) {
    const m = this.mentor;
    const started = Date.now();
    const top = await git(["rev-parse", "--show-toplevel"], folder);
    if (!top.ok) {
      const project = this.projectRoot(folder);
      const view = {
        repo: false, folder: m.label(project), files: [], warnings: [], message: "",
        explanation: "This folder isn't a Git repository yet. A repository records every version of your project, so you can go back, see what changed, and share it on GitHub.",
        commands: [`cd "${project}"`, "git init", "git add .gitignore", 'git commit -m "chore: add .gitignore"'],
        gitignore: !fs.existsSync(path.join(project, ".gitignore")),
      };
      if (view.gitignore && m.coworker?.isWritable(path.join(project, ".gitignore"))) {
        await m.coworker.proposeFiles({ kind: "gitignore", title: ".gitignore", label: m.label(project), plan: "A .gitignore keeps node_modules and your .env (secrets!) out of Git. Accept it BEFORE your first commit.", files: [{ path: path.join(project, ".gitignore"), after: "node_modules/\n.env\n.env.*\n!.env.example\ncoverage/\n*.log\n" }], signal });
      }
      this.show(view);
      return view;
    }
    const repo = path.resolve(top.out.trim());
    const status = parseStatus((await git(["status", "--porcelain=v1", "-b", "-uall"], repo)).out);
    const warnings = await this.safety(repo, status.files);
    await this.proposeGitignore(repo, warnings, signal);
    const recent = status.firstCommit ? [] : (await git(["log", "-5", "--pretty=%s"], repo)).out.split("\n").filter(Boolean);
    const view = { repo: true, folder: m.label(repo), branch: status.branch, firstCommit: status.firstCommit, files: status.files.slice(0, 40), warnings, recent, message: "", why: "", commands: [] };
    if (!status.files.length) {
      view.explanation = "Nothing to commit: everything is saved in Git already.";
      this.show(view);
      return view;
    }

    const dangerous = warnings.filter((w) => w.level === "danger");
    // A message from the AI, from the changes with secrets removed. Untracked files are shown by name only.
    const diff = redactSecrets((await git(["diff", "HEAD", "--no-color", "--unified=2"], repo)).out || (await git(["diff", "--no-color", "--unified=2"], repo)).out).slice(0, 5000);
    const stat = status.files.map((f) => `${f.status}: ${f.path}`).join("\n");
    const model = m.activeModel();
    const messages = prompts.commitMessageMessages({ branch: status.branch, stat, diff: diff || "(only new files; see the list above)", recent, ctx: m.context(model) });
    const route = m.chooseBrain("git", messages);
    m.emit("job-start", { kind: "git", title: `📝 Commit coach: ${status.files.length} changed file${status.files.length > 1 ? "s" : ""}`, model: m.brainLabel(route, model), brain: route.cloud ? "cloud" : "local", file: null, code: null, codeLanguage: null });
    // M1 Step 6 (the "nothing up" drill): the safety warnings above are plain code, so they're shown even when no AI
    // can write the message (before, a failed AI call hid them).
    let answer = null;
    try {
      answer = await m.askAI({ kind: "git", model, messages, route, signal, maxTokens: 300 });
    } catch (err) {
      if (signal?.aborted || err?.name === "AbortError") throw err;
      view.message = "";
      view.why = "";
      view.commands = dangerous.length ? dangerous.flatMap((w) => w.fix ?? []) : ['git commit -m "type: what you changed"'];
      view.explanation = `${dangerous.length ? "Fix the warnings first. Committing a secret puts it in the history for good, even if you delete it later. " : ""}No AI could write a message right now (${err.message.split(".")[0]}), so write your own: type: what changed, in the imperative mood.`;
      m.emit("job-error", { message: err.message }); // ends the "thinking" state; the panel below stays
      this.show(view);
      return view;
    }
    const parsed = prompts.parseCommitMessage(answer.raw);
    view.message = parsed.message || "chore: update project";
    view.why = parsed.why;
    const safeFiles = status.files.filter((f) => !dangerous.some((w) => w.file === f.path)).map((f) => f.path);
    view.commands = dangerous.length
      ? dangerous.flatMap((w) => w.fix ?? [])
      : [safeFiles.length <= 6 ? `git add ${safeFiles.map((f) => (/\s/.test(f) ? `"${f}"` : f)).join(" ")}` : "git add .", `git commit -m "${view.message.replace(/"/g, "'")}"`];
    view.explanation = dangerous.length
      ? "Fix the warnings first. Committing a secret puts it in the history for good, even if you delete it later."
      : "git add puts your changes into the next snapshot (staging). git commit saves that snapshot with a message. Run them in VS Code's terminal.";
    await m.finishJob({
      kind: "git", title: `📝 Commit coach: ${status.files.length} changed file${status.files.length > 1 ? "s" : ""}`, model: answer.model,
      raw: [`MESSAGE: ${view.message}`, parsed.why ? `WHY: ${parsed.why}` : "", `SAY: ${dangerous.length ? "Wait! Fix the warnings before you commit." : parsed.say || "Here's a commit message for your changes."}`].filter(Boolean).join("\n\n"),
      started, file: null, codeLanguage: null, evidence: null, facts: `${stat}\n${diff}`, reviewMode: null, codeLineLimit: null, quiet: false, signal, proven: false, brain: answer.brain, fallbackNote: answer.fallbackNote,
    });
    this.show(view);
    return view;
  }

  /** Plain-code safety checks: .env files, node_modules, and secrets inside the changes. */
  async safety(repo, files) {
    const warnings = [];
    for (const f of files) {
      const base = path.basename(f.path);
      if (/^\.env(\..+)?$/.test(base) && base !== ".env.example") {
        warnings.push({ level: "danger", ignore: ".env", file: f.path, text: `${f.path} would be committed. It holds secrets (keys, passwords).`,
          fix: ["(accept Kiritan's .gitignore change first)", ...(f.status === "new (untracked)" ? [] : [`git rm --cached "${f.path}"`])] });
        continue;
      }
      if (f.status === "deleted" || /node_modules\//.test(f.path)) continue;
      const full = path.join(repo, f.path);
      let text = "";
      try {
        if (fs.statSync(full).size <= 200 * 1024) text = fs.readFileSync(full, "utf8");
      } catch { continue; }
      for (const s of findSecrets(text)) {
        warnings.push({ level: "danger", file: f.path, text: `${f.path} line ${s.line} has ${s.name}. Move it to .env (and read it with process.env).`, fix: [`(move the secret on line ${s.line} of ${f.path} into .env, then run Commit coach again)`] });
      }
    }
    if (files.some((f) => f.path.startsWith("node_modules/"))) {
      warnings.push({ level: "warn", ignore: "node_modules/", file: "node_modules", text: "node_modules would be committed (thousands of files you can always reinstall).", fix: ["(accept Kiritan's .gitignore change)"] });
    }
    if (fs.existsSync(path.join(repo, ".env")) && !(await git(["check-ignore", "-q", ".env"], repo)).ok && !warnings.some((w) => w.file === ".env")) {
      warnings.push({ level: "warn", ignore: ".env", file: ".env", text: ".env isn't in .gitignore yet. It isn't changed right now, but add it before it ever gets committed.", fix: ["(accept Kiritan's .gitignore change)"] });
    }
    return warnings;
  }

  /**
   * Missing .gitignore lines become a proposal you accept. (Not "echo .env >> .gitignore": in Windows
   * PowerShell 5.1 that writes UTF-16, and Git then silently ignores the whole file.)
   */
  async proposeGitignore(repo, warnings, signal) {
    const missing = [...new Set(warnings.map((w) => w.ignore).filter(Boolean))];
    if (!missing.length || !this.mentor.coworker) return;
    const file = path.join(repo, ".gitignore");
    const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const lines = current.split(/\r?\n/).map((l) => l.trim());
    const add = missing.filter((entry) => !lines.includes(entry));
    if (!add.length || !this.mentor.coworker.isWritable(file)) return;
    const after = `${current}${current && !current.endsWith("\n") ? "\n" : ""}${add.join("\n")}\n`;
    await this.mentor.coworker.proposeFiles({ kind: "gitignore", title: ".gitignore", label: this.mentor.label(repo), plan: `Adds ${add.join(" and ")} to .gitignore, so Git never commits ${add.includes(".env") ? "your secrets" : "them"}.`, files: [{ path: file, after }], signal });
  }

  /** The nearest folder with package.json (or the folder itself). */
  projectRoot(folder) {
    let dir = folder;
    for (let i = 0; i < 6; i++) {
      if (fs.existsSync(path.join(dir, "package.json"))) return dir;
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    return folder;
  }

  async nudge() {
    if (Date.now() - this.lastNudge < 10 * 60 * 1000) return;
    const folder = this.folder();
    if (!folder) return;
    const top = await git(["rev-parse", "--show-toplevel"], folder);
    if (!top.ok) return;
    const count = parseStatus((await git(["status", "--porcelain=v1", "-b"], top.out.trim())).out).files.length;
    if (count >= 1) {
      this.lastNudge = Date.now();
      this.mentor.info(`📝 ${count} changed file${count > 1 ? "s" : ""} since your last commit. Good moment to commit: press 📝 Commit coach.`, "dim");
    }
  }

  show(view) {
    this.last = view;
    this.mentor.emit("git-coach", view);
  }
}
