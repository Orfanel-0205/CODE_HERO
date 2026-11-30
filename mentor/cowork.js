// Code with me (Phase 4.5): Kiritan writes code WITH you.
//
//   1. You ask: "fix this", "write this" (a comment or selection), "write tests", or "write this step" (Pair mode).
//   2. The AI (Groq first, the local model as backup) returns COMPLETE files.
//   3. Code checks them before you see anything: syntax, running lesson files, the exercise's tests,
//      or (for new tests) running them in a temporary copy of your folder.
//   4. You see exactly what changes (a diff) and press Accept or Reject, in Kiritan or in VS Code.
//      NOTHING in your files changes before you accept, and accepting can be undone.
//
// The lessons rule: in lessons/ she asks first, because writing it yourself is how you learn.
// "Write it anyway" always works (your Phase 1 rule: you can always ask for the full solution).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { diffLines, diffHunks, diffStats } from "./diff.js";
import * as prompts from "./prompts.js";
import { isLessonFile, runNodeTests, syntaxCheckCode } from "./verify.js";
import { findExercise, runExerciseTests, describeTests, testsProveIt } from "./exercises.js";
import { analyzeCode } from "./analysis.js";
import { containsPlaceholder, redactSecrets, moveSecretsToEnv } from "./privacy.js";
import { estimateTokens, BUDGET_SAFETY, CHARS_PER_TOKEN } from "./workcontext.js";

export const CODE_KINDS = { fix: "Fixing", write: "Writing code in", tests: "Writing tests for", step: "Writing the next step in" };
const MAX_FILES = 4;
const BLOCKED_PATH = /(^|[\\/])(\.env[^\\/]*|\.git|node_modules)([\\/]|$)|\.(pem|key|pfx)$/i;
// .env.example is the shareable template (names + fake values), so it may be written. .env never.
const ENV_EXAMPLE = /(^|[\\/])\.env\.example$/i;

// M0 Step 2: why a proposal with a placeholder can't be accepted, and the safe way out.
export const BLOCKED_MESSAGE = "This change contains ⟦REDACTED⟧: a placeholder for a secret the AI never saw. Accepting it would put a broken value in your code, so it's blocked. Press 🔑 Move it to .env: the code will read the secret with process.env instead, and you type the real value into .env yourself.";
const APPLY_TIMEOUT_MS = 15000;
const hashOf = (text) => crypto.createHash("sha1").update(String(text ?? "")).digest("hex");

export class CoWorker {
  constructor(mentor) {
    this.mentor = mentor;
    this.proposals = new Map(); // id -> proposal (kept in memory for this session)
    this.nextId = 1;
    this.gate = null;           // a lessons/ request waiting for "hint first" or "write it anyway"
    mentor.coworker = this;
  }

  /** Buttons and voice from the window: request / accept / reject / undo / gate. */
  handle(action, payload = {}) {
    switch (action) {
      case "request": return this.request({ ...payload, source: "window" });
      case "accept": return this.accept(Number(payload.id), { via: "window" });
      case "reject": return this.reject(Number(payload.id), { via: "window" });
      case "undo": return this.undo(Number(payload.id));
      case "gate": return this.answerGate(payload.answer);
      case "moveToEnv": return this.moveToEnv(Number(payload.id)).catch((err) => ({ ok: false, error: err.message }));
      default: throw new Error(`Unknown Code-with-me action: ${action}`);
    }
  }

  latestPending() {
    return [...this.proposals.values()].reverse().find((p) => p.status === "pending") ?? null;
  }

  // ---------- 1. Asking ----------

  /**
   * kind: "fix" | "write" | "tests" | "step". file/content default to what's open in VS Code
   * (or your last saved file). force skips the lessons/ question.
   */
  request({ kind = "fix", file = null, instruction = "", force = false, source = "window" } = {}) {
    const m = this.mentor;
    if (!CODE_KINDS[kind]) return { ok: false, error: `Unknown request: ${kind}` };
    // M2 Step 3: the active window's code file, else the one saved this session (WorkContext's one rule). The content
    // is assembled when the task runs (the validated editor or CODE_HERO's disk), never taken from a request.
    const target = file ? path.resolve(file) : m.currentFile({ codeOnly: true });
    if (!target) return this.refuse("Open a file in VS Code (or save one) first, so I know where to write.");
    if (!this.isWritable(target)) {
      return this.refuse(this.inEditorWorkspace(target)
        ? "That folder is outside CODE_HERO, so I only write there through VS Code. Make sure VS Code shows Kiritan as connected, then ask again."
        : "I only write code inside CODE_HERO's lessons/ or projects/ folders, or in the folder you have open in VS Code.");
    }
    if (kind === "write" && !instruction) instruction = this.instructionFromEditor(target);
    if (kind === "write" && !instruction) {
      return this.refuse("Tell me what to write: put a comment like // returns the biggest number in the list on the line, click it, then ask again. Or select some code.");
    }
    if (isLessonFile(target, m.root) && !force) {
      this.gate = { kind, file: target, instruction };
      const view = { kind, file: m.label(target), message: "This is a lesson, so writing it yourself is how you learn it. Want a hint first, or should I write it?" };
      m.emit("code-gate", view);
      m.pushEditorEvent?.("gate", view);
      m.emit("say", "This is a lesson. Want a hint first, or should I write it?");
      return { ok: true, gated: true };
    }
    this.gate = null;
    m.enqueue({ type: "task", file: target, run: (signal) => this.run({ kind, file: target, instruction, source }, signal) });
    return { ok: true };
  }

  refuse(message) {
    this.mentor.info(`· ${message}`, "warn");
    return { ok: false, error: message };
  }

  answerGate(answer) {
    const gate = this.gate;
    this.gate = null;
    this.mentor.emit("code-gate", null);
    if (!gate) return { ok: false, error: "Nothing is waiting." };
    if (answer === "write") return this.request({ ...gate, force: true });
    // "hint": the hint ladder (Phase 3) for the same problem
    if (this.mentor.teacher) this.mentor.teacher.moreHelp();
    return { ok: true, hint: true };
  }

  /** "write this": the selected text, or the comment on (or just above) your cursor line. */
  instructionFromEditor(file) {
    const e = this.mentor.activeEditor();
    if (!e || e.file !== file || typeof e.content !== "string") return "";
    if (e.selection?.text?.trim()) return e.selection.text.trim().slice(0, 1000);
    const lines = e.content.split(/\r?\n/);
    const at = (e.cursor?.line ?? 1) - 1;
    for (const index of [at, at - 1]) {
      const line = lines[index]?.trim() ?? "";
      const comment = line.match(/^(?:\/\/|#|\/\*+|\*)\s*(.+?)\s*(?:\*\/)?$/);
      if (comment && comment[1].length > 3) return comment[1];
    }
    return "";
  }

  /**
   * Where Kiritan may propose changes:
   *   - CODE_HERO's lessons/ and projects/ (she can write these herself, with a backup and Undo), or
   *   - your own project in the folder open in VS Code, ONLY while VS Code is connected,
   *     because then only the VS Code extension applies the edit (one Ctrl+Z undoes it).
   * Never secret files, .git or node_modules.
   */
  isWritable(file) {
    const m = this.mentor;
    if (BLOCKED_PATH.test(file) && !ENV_EXAMPLE.test(file)) return false;
    if (m.isInsideRoot(file)) return m.config.watchFolders.includes(m.rel(file).split("/")[0]);
    return this.inEditorWorkspace(file) && m.editorConnected;
  }

  inEditorWorkspace(file) {
    // M2 Step 1: the folders of the window Kiritan knows (kept while it's silent, so the refusal can say "through VS
    // Code"); writing there still needs a connected VS Code (isWritable).
    const folders = this.mentor.workContext.knownWorkspaceFolders();
    const norm = (p) => path.resolve(p).toLowerCase();
    return folders.some((folder) => {
      const rel = path.relative(norm(folder), norm(file));
      return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
    });
  }

  /** Files outside CODE_HERO are only ever changed by VS Code, never written by Kiritan herself. */
  needsEditor(p) {
    return p.files.some((f) => !this.mentor.isInsideRoot(f.path));
  }

  // ---------- 2 + 3. Writing and checking ----------

  async run({ kind, file, instruction, source }, signal) {
    const m = this.mentor;
    const started = Date.now();
    const label = m.label(file);
    const ext = path.extname(file).toLowerCase();
    const language = { ".py": "Python", ".php": "PHP", ".html": "HTML", ".css": "CSS", ".ts": "TypeScript" }[ext] ?? "JavaScript";
    const isJs = [".js", ".mjs", ".cjs"].includes(ext);
    const model = m.activeModel();
    const ctx = m.context(model);
    let code;
    try {
      code = m.codeFor(file); // the validated editor content or CODE_HERO's disk (M2 Step 3)
    } catch (err) {
      return this.refuse(err.message);
    }
    const maxTokens = Math.min(4000, Math.max(1500, Math.round(code.length / 2) + 800));

    // The exercise's tests (run HERE, before writing): the "relevant test context".
    const exercise = findExercise(file);
    const testsBefore = exercise ? await runExerciseTests(exercise, { content: code, signal, sandbox: m.sandbox }) : null;
    if (testsBefore) m.audit?.record("code.run", { what: "exercise tests (before writing)", file: label, sandboxed: Boolean(testsBefore.sandboxed), ran: testsBefore.ran, passed: testsBefore.passed ?? 0, total: testsBefore.total ?? 0, denials: testsBefore.denials ?? [] });
    const testFileLabel = kind === "tests" ? m.label(path.join(path.dirname(file), `${path.basename(file, ext)}.test${ext || ".js"}`)) : "";
    const testsText = testsBefore ? describeTests(testsBefore, exercise) : "";
    // Test files that belong to THIS file (never the rest of the folder or workspace).
    const projectFiles = this.siblingNames(file).filter((n) => n.startsWith(`${path.basename(file, ext)}.test.`) || n.startsWith(`${path.basename(file, ext)}.spec.`));
    const build = (codeText, problemsText) => prompts.codeTaskMessages({ kind, instruction, fileLabel: label, codeLanguage: language, code: codeText, problems: problemsText, testsText, projectFiles, testFileLabel, ctx });

    // M2 Step 3: the "code" recipe: the target file (ALL of it, since it's rewritten, or the task refuses), its
    // validated VS Code problems, and its tests. Never the terminal, never the rest of the workspace.
    const bundle = m.contextFor("code", { file, contextTokens: m.config.engineeringContextSize, answerTokens: maxTokens, reserveText: m.promptChars(build("", "")) });
    if (!bundle.code) {
      const why = bundle.excluded.find((e) => e.source === "file")?.reason ?? "it isn't available";
      return this.refuse(`I can't write ${label} with the local model: ${why}. Ask about one part of it instead.`);
    }
    m.lastContext = m.describeBundle(bundle);
    // Real facts for the prompt: VS Code's problems (validated, this file only) and the code reader.
    const problems = bundle.problems.map((d) => `line ${d.line}: ${d.message}`);
    if (isJs) {
      try { for (const mistake of analyzeCode(code).mistakes) problems.push(`line ${mistake.line}: ${mistake.message}`); } catch { /* unparsable: the syntax check will say */ }
    }
    const messages = build(code, [...new Set(problems)].slice(0, 12).join("\n"));

    const route = m.chooseBrain("code", messages);
    const title = `✍ ${CODE_KINDS[kind]} ${label}`;
    m.emit("job-start", { kind: "code", title, model: m.brainLabel(route, model), brain: route.cloud ? "cloud" : "local", file: label, code, codeLanguage: language });
    const answer = await m.askAI({
      kind: "code", model, messages, route, signal, engineering: true,
      contextSize: m.config.engineeringContextSize,
      maxTokens,
    });

    const parsed = prompts.parseCodeProposal(answer.raw, label);
    const files = this.resolveFiles(parsed.files, file, code);
    const checks = files.length ? await this.check({ kind, file, files, exercise, testsBefore, signal }) : [];
    if (signal?.aborted) throw Object.assign(new Error("Cancelled"), { name: "AbortError" });
    const notes = [];
    if (parsed.files.length > files.length) notes.push(`Skipped ${parsed.files.length - files.length} file(s): I only write inside this folder, and never to secret files.`);
    if (!files.length) notes.push("Kiritan didn't return any usable code changes. Try asking again, a bit more specifically.");
    const proven = checks.length > 0 && checks.every((c) => c.ok) && checks.some((c) => c.proves);

    // The explanation goes through the normal fact-checker; the code is checked by running it (above).
    const prose = [parsed.plan ? `PLAN: ${parsed.plan}` : "", ...checks.map((c) => `CHECK: ${c.label}`), parsed.say ? `SAY: ${parsed.say}` : ""].filter(Boolean).join("\n\n");
    const job = await m.finishJob({
      kind: "code", title, model: answer.model, raw: prose || "SAY: I couldn't write that one.", started, file, codeLanguage: language,
      evidence: null, facts: `${code}\n${problems.join("\n")}\n${testsBefore ? describeTests(testsBefore, exercise) : ""}\n${checks.map((c) => c.label).join("\n")}`,
      reviewMode: null, codeLineLimit: null, quiet: false, signal, proven, brain: answer.brain, fallbackNote: answer.fallbackNote,
      transform: (text) => ({ text, notes }), hiddenSecrets: answer.hidden, mask: answer.mask,
    });
    if (!files.length) return job;
    this.createProposal({ kind, source, title, label, plan: parsed.plan, say: parsed.say, checks, model: answer.model, files, packages: parsed.packages, run: parsed.run });
    return job;
  }

  /** Turns checked files into a proposal you accept or reject (window + VS Code). Also used by the planner. */
  createProposal({ kind, source = "window", title, label, plan = "", say = "", checks = [], model = "", files, packages = [], run = "" }) {
    const m = this.mentor;
    const proposal = {
      id: this.nextId++, kind, status: "pending", source, createdAt: new Date().toISOString(),
      file: label, plan, checks, ok: checks.every((c) => c.ok), model, packages, run,
      files: files.map((f) => {
        const ops = diffLines(f.before ?? "", f.after);
        return { notes: [], ...f, beforeHash: hashOf(f.before ?? ""), hunks: diffHunks(ops), stats: diffStats(ops) };
      }),
    };
    // M0 Step 2: the AI copied a placeholder instead of real code. Real secrets are never restored,
    // so this proposal can't be accepted (anywhere); "Move it to .env" is offered instead.
    const withPlaceholder = proposal.files.filter((f) => containsPlaceholder(f.after)).map((f) => f.label);
    if (withPlaceholder.length) proposal.blocked = { files: withPlaceholder, message: BLOCKED_MESSAGE };
    this.proposals.set(proposal.id, proposal);
    m.emit("proposal", this.view(proposal));
    // A blocked proposal never goes to VS Code, so no Accept button there can apply it.
    if (m.editorConnected && !proposal.blocked) m.pushEditorEvent("proposal", this.editorView(proposal));
    m.recordEvent({ kind: "code", title: `Proposed: ${title}`, file: label, files: proposal.files.length, ok: proposal.ok, say: say || "Proposed a change" });
    m.audit?.record("proposal.created", { id: proposal.id, kind, files: proposal.files.map((f) => f.label), ok: proposal.ok, blocked: Boolean(proposal.blocked) });
    return proposal;
  }

  /** Ready-made files (no AI), like the planner's PLAN.md: same checks, same Accept / Reject. */
  async proposeFiles({ kind = "plan", title, label, plan = "", files, signal }) {
    const resolved = files.map(({ path: file, after, notes = [] }) => {
      const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
      return { path: file, label: this.mentor.label(file), isNew: before === null, before, after, notes };
    }).filter((f) => f.before !== f.after && this.isWritable(f.path));
    if (!resolved.length) return null;
    const checks = await this.check({ kind, file: null, files: resolved, exercise: null, testsBefore: null, signal });
    return this.createProposal({ kind, title, label, plan, checks, files: resolved });
  }

  // ---------- Build a planned project step (Phase 4.6) ----------

  /** "🏗 Build this step": writes one step of a planned project (several files and folders). */
  requestBuild({ root, plan, stepIndex, source = "window" } = {}) {
    const m = this.mentor;
    if (!root || !plan?.steps?.[stepIndex]) return this.refuse("There's no planned step to build yet. Type your idea and press 🏗 Plan a project first.");
    if (!this.isWritable(path.join(root, "PLAN.md"))) {
      return this.refuse(m.isInsideRoot(root)
        ? "I only build projects inside CODE_HERO/projects, or in the folder you have open in VS Code."
        : "That project is outside CODE_HERO, so I only write there through VS Code. Make sure VS Code shows Kiritan as connected.");
    }
    m.enqueue({ type: "task", file: root, run: (signal) => this.runBuild({ root, plan, stepIndex, source }, signal) });
    return { ok: true };
  }

  async runBuild({ root, plan, stepIndex, source }, signal) {
    const m = this.mentor;
    const started = Date.now();
    const model = m.activeModel();
    const step = plan.steps[stepIndex];
    const label = m.label(root);
    const ctx = m.context(model);
    // M2 Step 3: a project Kiritan is building inside CODE_HERO/projects shares its own file list and the files this step
    // names. YOUR project outside CODE_HERO shares neither: its file tree needs the Step 4 checkbox (D4).
    const shareProject = m.isInsideRoot(root);
    const existing = shareProject ? this.projectFiles(root) : [];
    const wanted = new Set([...(step.files ?? []), "package.json"].map((f) => f.replace(/\\/g, "/").replace(/^\.?\//, "")));
    // The files this step names (and package.json) are sent in full, within the measured budget (8,192 tokens minus the
    // 4,000-token answer, 10% kept free; at most 6,000 characters, as before).
    const reserve = m.promptChars(prompts.buildStepMessages({ plan, step, index: stepIndex, existingTree: existing.join("\n"), existingFiles: [], projectLabel: label, ctx }));
    let budget = Math.min(6000, Math.floor((Math.floor((m.config.engineeringContextSize - 4000) * BUDGET_SAFETY) - estimateTokens(reserve)) * CHARS_PER_TOKEN));
    const existingFiles = [];
    const skipped = [];
    for (const rel of existing) {
      if (!wanted.has(rel)) continue;
      const code = fs.readFileSync(path.join(root, rel), "utf8");
      if (code.length > budget) { skipped.push(rel); continue; }
      existingFiles.push({ path: rel, code });
      budget -= code.length;
    }
    m.lastContext = {
      task: "build", file: null, included: [shareProject ? "project-files" : null, existingFiles.length ? "step-files" : null].filter(Boolean),
      excluded: shareProject ? [] : [{ source: "project-tree", reason: "your own project's file tree is shared only with the Step 4 checkbox (D4)" }],
      truncated: skipped.length ? [{ source: "step-files", originalChars: skipped.length, includedChars: 0, detail: `${skipped.length} named file(s) didn't fit and weren't sent: ${skipped.join(", ")}` }] : [],
      check: "none", budget: null,
    };
    const messages = prompts.buildStepMessages({ plan, step, index: stepIndex, existingTree: existing.join("\n"), existingFiles, projectLabel: label, ctx });
    const route = m.chooseBrain("code", messages);
    const title = `🏗 Step ${stepIndex + 1}: ${step.text}`.slice(0, 140);
    m.emit("job-start", { kind: "code", title, model: m.brainLabel(route, model), brain: route.cloud ? "cloud" : "local", file: label, code: null, codeLanguage: null });
    const answer = await m.askAI({ kind: "code", model, messages, route, signal, engineering: true, contextSize: m.config.engineeringContextSize, maxTokens: 4000 });

    const parsed = prompts.parseCodeProposal(answer.raw, null);
    const files = this.resolveFiles(parsed.files, null, null, { folder: root, labelDir: label, max: 8 });
    const checks = files.length ? await this.check({ kind: "build", file: null, files, exercise: null, testsBefore: null, signal }) : [];
    if (signal?.aborted) throw Object.assign(new Error("Cancelled"), { name: "AbortError" });
    const notes = [];
    if (parsed.files.length > files.length) notes.push(`Skipped ${parsed.files.length - files.length} file(s): I only write inside the project folder, and never to secret files.`);
    if (!files.length) notes.push("Kiritan didn't return any usable files for this step. Try 🏗 Build this step again.");
    const prose = [parsed.plan ? `PLAN: ${parsed.plan}` : "", ...checks.map((c) => `CHECK: ${c.label}`), parsed.say ? `SAY: ${parsed.say}` : ""].filter(Boolean).join("\n\n");
    const job = await m.finishJob({
      kind: "code", title, model: answer.model, raw: prose || "SAY: I couldn't build that step.", started, file: null, codeLanguage: null,
      evidence: null, facts: `${plan.summary}\n${plan.tree}\n${plan.sql}\n${checks.map((c) => c.label).join("\n")}`,
      reviewMode: null, codeLineLimit: null, quiet: false, signal, proven: false, brain: answer.brain, fallbackNote: answer.fallbackNote,
      transform: (text) => ({ text, notes }),
    });
    if (files.length) this.createProposal({ kind: "build", source, title, label, plan: parsed.plan, say: parsed.say, checks, model: answer.model, files, packages: parsed.packages, run: parsed.run });
    return job;
  }

  /** The project's files (relative paths), skipping node_modules, .git, build output and secret files. */
  projectFiles(root, max = 80) {
    const out = [];
    const walk = (dir, depth) => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (out.length >= max || BLOCKED_PATH.test(entry.name) || ["node_modules", ".git", "dist", "build", "coverage"].includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory() && depth < 5) walk(full, depth + 1);
        else if (entry.isFile()) out.push(path.relative(root, full).split(path.sep).join("/"));
      }
    };
    walk(root, 0);
    return out;
  }

  /**
   * Paths the AI gave → real files, only inside one folder (your file's folder, or the project folder
   * for build steps), never secret files.
   */
  resolveFiles(list, baseFile, baseCode, { folder = path.dirname(baseFile), labelDir = path.posix.dirname(this.mentor.label(baseFile)), max = MAX_FILES } = {}) {
    const m = this.mentor;
    const out = [];
    for (const item of list.slice(0, max)) {
      const raw = item.path.replace(/^["'`]|["'`]$/g, "").replace(/\\/g, "/").replace(/^\.\//, "").trim();
      let resolved;
      if (baseFile && (raw === m.label(baseFile) || raw === path.basename(baseFile))) resolved = baseFile;
      else if (raw.startsWith(`${labelDir}/`)) resolved = path.join(folder, raw.slice(labelDir.length + 1)); // "projects/calc/x.js" → inside the folder
      else if (raw.startsWith(`${path.basename(folder)}/`)) resolved = path.join(folder, raw.slice(path.basename(folder).length + 1)); // "shop-api/src/x.js"
      else if (m.isInsideRoot(folder) && m.config.watchFolders.some((w) => raw.startsWith(`${w}/`))) resolved = path.resolve(m.root, raw);
      else resolved = path.resolve(folder, raw);
      const rel = path.relative(folder, resolved);
      if (rel.startsWith("..") || path.isAbsolute(rel) || !this.isWritable(resolved)) continue;
      if (Buffer.byteLength(item.code) > m.config.maxFileKB * 1024) continue;
      let before = null;
      if (resolved === baseFile) before = baseCode;
      else if (fs.existsSync(resolved)) before = fs.readFileSync(resolved, "utf8");
      if (before === item.code) continue; // no change
      if (out.some((f) => f.path === resolved)) continue;
      out.push({ path: resolved, label: m.label(resolved), isNew: before === null, before, after: item.code, notes: item.notes ?? [] });
    }
    return out;
  }

  /** Code verifies: every check here is real, and its label says exactly what was (and wasn't) checked. */
  async check({ kind, file, files, exercise, testsBefore, signal }) {
    const m = this.mentor;
    const options = { nodePath: m.config.verify.nodePath, timeoutMs: m.config.verify.timeoutSeconds * 1000, signal };
    const checks = [];
    for (const f of files) {
      if (/\.(c|m)?js$/i.test(f.path)) {
        const syntax = await syntaxCheckCode(f.after, { ...options, ext: path.extname(f.path) });
        if (!syntax.ok) checks.push({ ok: false, label: `⚠ ${f.label} has a syntax error, so don't accept it.`, output: syntax.output });
      } else if (/\.json$/i.test(f.path)) {
        try { JSON.parse(f.after); } catch (err) { checks.push({ ok: false, label: `⚠ ${f.label} isn't valid JSON (${err.message}), so don't accept it.` }); }
      }
    }
    if (checks.some((c) => !c.ok)) return checks;
    const sqlChecks = await this.checkSql(files);
    if (sqlChecks.some((c) => !c.ok)) return sqlChecks;
    const codeChecks = await this.checkCode({ kind, file, files, exercise, testsBefore, options, signal, hasOther: sqlChecks.length > 0 });
    return [...sqlChecks, ...codeChecks];
  }

  /**
   * SQL files run in the test database (kiritan_sandbox) inside a transaction that's always rolled back.
   * Earlier migrations in the same folder run first, so 002 can use the tables 001 creates.
   */
  async checkSql(files) {
    const m = this.mentor;
    const sqlFiles = files.filter((f) => /\.sql$/i.test(f.path));
    if (!sqlFiles.length) return [];
    if (!m.sql) return [{ ok: true, label: "· SQL not checked yet: set up the test database once (README → PostgreSQL), and every migration gets run before you see it." }];
    const proposed = new Set(sqlFiles.map((f) => f.path));
    const sequence = [];
    for (const folder of new Set(sqlFiles.map((f) => path.dirname(f.path)))) {
      let existing = [];
      try {
        existing = fs.readdirSync(folder).filter((n) => /\.sql$/i.test(n)).map((n) => path.join(folder, n)).filter((p) => !proposed.has(p));
      } catch { /* a new folder */ }
      const all = [
        ...existing.map((p) => ({ path: p, label: m.label(p), sql: fs.readFileSync(p, "utf8"), isNew: false })),
        ...sqlFiles.filter((f) => path.dirname(f.path) === folder).map((f) => ({ path: f.path, label: f.label, sql: f.after, isNew: true })),
      ].sort((a, b) => path.basename(a.path).localeCompare(path.basename(b.path)));
      const last = Math.max(...all.map((x, i) => (x.isNew ? i : -1)));
      sequence.push(...all.slice(0, last + 1));
    }
    const result = await m.sql.check(sequence.map((s) => ({ name: s.label, sql: s.sql })));
    m.audit?.record("sql.check", { files: sequence.map((s) => s.label), connected: result.connected, ok: result.ok, failedFile: result.failedFile ?? null });
    if (!result.connected) return [{ ok: true, label: `· SQL not checked: ${result.error}` }];
    const earlier = sequence.filter((s) => !s.isNew).length;
    if (result.ok) {
      return [{ ok: true, label: `✓ Ran the SQL in the test database (then undid it)${earlier ? `, after ${earlier} earlier migration${earlier > 1 ? "s" : ""}` : ""}: it works.${result.stripped ? " (Its own BEGIN/COMMIT lines were left out.)" : ""}` }];
    }
    const theirs = sequence.find((s) => s.label === result.failedFile && !s.isNew);
    return [{ ok: false, label: `⚠ SQL error in ${result.failedFile}${result.line ? ` line ${result.line}` : ""}: ${result.error}.${theirs ? " (That's an EARLIER migration, not the new one.)" : ""} Don't accept it yet.` }];
  }

  async checkCode({ kind, file, files, exercise, testsBefore, options, signal, hasOther }) {
    const m = this.mentor;
    const checks = [];
    const main = files.find((f) => f.path === file);
    if (kind === "tests") {
      const folder = path.dirname(file);
      const tests = files.filter((f) => /\.test\.(c|m)?js$/i.test(f.path));
      if (!tests.length) return [...checks, { ok: false, label: "⚠ No test file came back, so nothing was tested." }];
      const fileMap = this.folderFiles(folder);
      for (const f of files) fileMap[path.relative(folder, f.path).split(path.sep).join("/")] = f.after;
      const testRel = path.relative(folder, tests[0].path).split(path.sep).join("/");
      const run = await runNodeTests(fileMap, testRel, { timeoutMs: 15000, signal, sandbox: m.sandbox });
      m.audit?.record("code.run", { what: "new tests (sandbox)", file: tests[0].label, sandboxed: Boolean(run.sandboxed), passed: run.passed, failed: run.failed, timedOut: run.timedOut, denials: run.denials ?? [] });
      if (run.notRun) return [...checks, { ok: false, label: `⚠ The new tests weren't run: ${run.output}` }];
      // M0 Step 5: a proposal whose code tries something the sandbox blocks fails its checks.
      if (run.denials?.length) return [...checks, { ok: false, label: `⚠ blocked: ${run.denials.join("; ")}. Don't accept it.`, output: run.output }];
      if (run.timedOut) return [...checks, { ok: false, label: "⚠ The new tests didn't finish within 15 s.", output: run.output }];
      if (!run.passed && !run.failed) return [...checks, { ok: false, label: "⚠ The new tests didn't run (no test results).", output: run.output }];
      // Adjustment A: tests the AI wrote never PROVE the code works (they run in the same process as the code,
      // which could print anything). They're reported by the sandboxed run, and that's all they are.
      return [...checks, run.failed
        ? { ok: true, label: `✓ Ran the new tests in the sandbox: ${run.passed} passing, ${run.failed} failing (reported by the sandboxed run). A failing test means either your code has a bug or the test is wrong. Check which!`, output: run.output }
        : { ok: true, proves: false, label: `✓ Ran the new tests in the sandbox: all ${run.passed} pass (reported by the sandboxed run; tests the AI wrote can't prove the code works).`, output: run.output }];
    }
    if (main && exercise) {
      const after = await runExerciseTests(exercise, { content: main.after, signal, sandbox: m.sandbox });
      m.audit?.record("code.run", { what: "exercise tests (proposed code)", file: main.label, sandboxed: Boolean(after.sandboxed), ran: after.ran, passed: after.passed ?? 0, total: after.total ?? 0, denials: after.denials ?? [] });
      const was = testsBefore?.ran ? `${testsBefore.passed}/${testsBefore.total}` : "?";
      if (after.denials?.length) return [...checks, { ok: false, label: `⚠ blocked: ${after.denials.join("; ")}. Don't accept it.` }];
      if (!after.ran) return [...checks, { ok: false, label: `⚠ The lesson's tests couldn't run: ${after.error}` }];
      const worse = testsBefore?.ran && after.passed < testsBefore.passed;
      // The lesson's own (hand-written) tests may prove it works; the label still says where the result comes from.
      return [...checks, { ok: !worse, proves: testsProveIt(after), label: `${worse ? "⚠" : "✓"} Lesson tests: ${was} → ${after.passed}/${after.total} passing (reported by the sandboxed run)${worse ? ". That's worse, so don't accept it." : ""}` }];
    }
    if (main && /\.(c|m)?js$/i.test(file)) {
      const result = await m.checkSuggestedCode(main.after, file, signal); // runs it (in the sandbox) for lesson files
      // Adjustment A: AI code that runs without crashing isn't PROVEN to work.
      return [...checks, { ok: result.ok, proves: false, label: result.label, output: result.output }];
    }
    if (files.some((f) => /\.(c|m)?js$/i.test(f.path))) return [...checks, { ok: true, label: "✓ Syntax checked (not run)" }];
    if (hasOther || files.some((f) => /\.json$/i.test(f.path))) return files.some((f) => /\.json$/i.test(f.path)) ? [{ ok: true, label: "✓ JSON is valid" }] : [];
    if (files.every((f) => /\.(md|txt)$|(^|[\\/])\.gitignore$|\.env\.example$/i.test(f.path))) return [{ ok: true, label: "· A text file: there's nothing to run, so just read it before you accept." }];
    return [{ ok: true, label: "· Not a JavaScript file, so I couldn't check it. Read it carefully before you accept." }];
  }

  siblingNames(file) {
    try {
      return fs.readdirSync(path.dirname(file), { withFileTypes: true })
        .filter((d) => d.isFile() && !BLOCKED_PATH.test(d.name) && d.name !== path.basename(file))
        .map((d) => d.name).slice(0, 20);
    } catch {
      return [];
    }
  }

  /** The folder's small code files (two levels deep), for running new tests in a temporary copy. */
  folderFiles(folder) {
    const m = this.mentor;
    const files = {};
    const editor = m.activeEditor();
    const walk = (dir, depth) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (BLOCKED_PATH.test(entry.name) || ["node_modules", ".git", "dist", "build"].includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory() && depth < 2) walk(full, depth + 1);
        else if (entry.isFile() && /\.(c|m)?js$|\.json$/i.test(entry.name) && fs.statSync(full).size <= m.config.maxFileKB * 1024) {
          const rel = path.relative(folder, full).split(path.sep).join("/");
          files[rel] = editor?.file === full && typeof editor.content === "string" ? editor.content : fs.readFileSync(full, "utf8");
        }
      }
    };
    try { walk(folder, 0); } catch { /* folder vanished */ }
    return files;
  }

  // ---------- 4. Accept / reject / undo ----------

  accept(id, { via = "window" } = {}) {
    const m = this.mentor;
    const p = this.proposals.get(id);
    if (!p || p.status !== "pending") return { ok: false, error: "That change isn't waiting anymore." };
    if (p.blocked) {
      // Not even "accept anyway": the code would contain ⟦REDACTED⟧ instead of a value.
      this.update(p, "pending", `🔑 ${BLOCKED_MESSAGE}`);
      m.audit?.record("proposal.refused", { id, via, reason: "it contains a hidden-secret placeholder" });
      return { ok: false, blocked: true, error: BLOCKED_MESSAGE };
    }
    if (!p.ok && via === "voice") return { ok: false, error: "That change failed its checks, so accept it with the button if you really want it." };
    if (this.isStale(p)) {
      this.update(p, "stale", "Your file changed after I wrote this, so I didn't apply it. Ask me again.");
      return { ok: false, error: p.message };
    }
    if (this.needsEditor(p) && !m.editorConnected) {
      this.update(p, "pending", "This change is outside CODE_HERO, so only VS Code can apply it. Connect VS Code (the Kiritan extension), then press Accept again.");
      return { ok: false, error: p.message };
    }
    if (m.editorConnected && via !== "editor") {
      // VS Code applies it (as one undoable edit), so unsaved work in your editor is respected.
      this.update(p, "applying", "Applying it in VS Code...");
      m.pushEditorEvent("apply", this.editorView(p));
      clearTimeout(p.applyTimer);
      p.applyTimer = setTimeout(() => {
        if (p.status === "applying") this.update(p, "pending", "VS Code didn't answer. Press Accept again (or close VS Code and I'll write the file myself).");
      }, APPLY_TIMEOUT_MS);
      p.applyTimer.unref?.();
      return { ok: true, applying: true };
    }
    try {
      this.writeFiles(p);
    } catch (err) {
      this.update(p, "pending", `Couldn't write the file: ${err.message}`);
      return { ok: false, error: p.message };
    }
    this.applied(p, "Written to disk. You can undo it here.");
    return { ok: true };
  }

  reject(id, { via = "window" } = {}) {
    const p = this.proposals.get(id);
    if (!p || !["pending", "applying"].includes(p.status)) return { ok: false, error: "That change isn't waiting anymore." };
    this.update(p, "rejected", "Rejected. Nothing changed.");
    if (via !== "editor" && this.mentor.editorConnected) this.mentor.pushEditorEvent("resolved", { id, status: "rejected" });
    this.mentor.recordEvent({ kind: "code", title: `Rejected: ${p.file}`, say: "Rejected" }, { emit: false });
    this.mentor.audit?.record("proposal.rejected", { id, via });
    return { ok: true };
  }

  /** The VS Code extension reports back: "applied", "rejected", "stale" or "failed". */
  resolveFromEditor({ id, action, message = "" } = {}) {
    const p = this.proposals.get(Number(id));
    if (!p) return { ok: false, error: "Unknown change." };
    if (p.blocked && action === "applied") return { ok: false, error: "That change is blocked (it contains a placeholder), so it can't be applied." };
    clearTimeout(p.applyTimer);
    if (action === "applied" && ["pending", "applying"].includes(p.status)) this.applied(p, "Applied in VS Code. Press Ctrl+Z there to undo, and save when you're happy.", { viaEditor: true });
    else if (action === "rejected") return this.reject(p.id, { via: "editor" });
    else if (action === "stale") this.update(p, "stale", "Your file changed after I wrote this, so VS Code didn't apply it. Ask me again.");
    else if (action === "failed") this.update(p, "pending", `VS Code couldn't apply it: ${String(message).slice(0, 200)}`);
    return { ok: true };
  }

  undo(id) {
    const p = this.proposals.get(id);
    if (!p || p.status !== "applied" || !p.backup) return { ok: false, error: "Only changes I wrote to disk can be undone here (in VS Code, use Ctrl+Z)." };
    for (const f of p.files) {
      const now = fs.existsSync(f.path) ? fs.readFileSync(f.path, "utf8") : null;
      if (now !== f.after) {
        this.update(p, "applied", `${f.label} changed since then, so I didn't undo it (your newer work is safe).`);
        return { ok: false, error: p.message };
      }
    }
    for (const f of p.files) {
      if (f.before === null) fs.rmSync(f.path, { force: true });
      else fs.writeFileSync(f.path, f.before, "utf8");
    }
    this.update(p, "undone", "Undone. Your files are back to how they were.");
    this.mentor.audit?.record("proposal.undone", { id, files: p.files.map((f) => f.label) });
    return { ok: true };
  }

  // ---------- 5. A blocked proposal → "🔑 Move it to .env" (M0 Step 2) ----------

  /**
   * Turns a blocked proposal into a new one that reads the secret with process.env.NAME, plus the NAME
   * (with a fake value) in the project's .env.example. No real secret is ever written by Kiritan:
   * you type the real value into .env yourself. The new proposal gets the same checks and Accept / Reject.
   */
  async moveToEnv(id) {
    const m = this.mentor;
    const p = this.proposals.get(id);
    if (!p || p.status !== "pending" || !p.blocked) return { ok: false, error: "That change isn't waiting for this anymore." };
    const moved = moveSecretsToEnv(p.files.map((f) => ({ path: f.path, after: f.after })));
    const names = moved.vars.map((v) => v.name);
    const files = p.files.map((f, i) => ({
      path: f.path, label: f.label, isNew: f.isNew, before: f.before, after: moved.files[i].after,
      notes: moved.files[i].changed && /\.(c|m)?[jt]sx?$/i.test(f.path) && names.length
        ? [...(f.notes ?? []), `🔑 **Environment variable**: the secret now comes from \`process.env\` (${names.map((n) => `\`${n}\``).join(", ")}), not from the code. The code can go to Git and GitHub; the value stays on your laptop.`]
        : (f.notes ?? []),
    }));

    const folder = this.projectFolder(p.files[0].path);
    const envExample = path.join(folder, ".env.example");
    if (moved.vars.length && this.isWritable(envExample)) {
      const proposed = files.find((f) => f.path === envExample);
      const current = proposed ? proposed.after : (fs.existsSync(envExample) ? fs.readFileSync(envExample, "utf8") : null);
      const missing = moved.vars.filter((v) => !new RegExp(`^\\s*${v.name}\\s*=`, "m").test(current ?? ""));
      if (missing.length) {
        const base = current ?? "";
        const after = `${base}${base && !base.endsWith("\n") ? "\n" : ""}${missing.map((v) => `${v.name}=${v.example}`).join("\n")}\n`;
        if (proposed) proposed.after = after;
        else files.push({ path: envExample, label: m.label(envExample), isNew: current === null, before: current, after, notes: ["🔑 **.env.example**: the names your code needs, with fake values. Safe to commit. Your real values go in **.env**, which Git ignores."] });
      }
    }

    const main = p.files[0].path;
    const exercise = findExercise(main);
    const checks = await this.check({ kind: p.kind === "tests" ? "fix" : p.kind, file: main, files, exercise, testsBefore: null });
    const start = path.relative(folder, main).split(path.sep).join("/");
    const plan = [
      `🔑 The secret now comes from the environment${names.length ? `: ${names.map((n) => `\`process.env.${n}\``).join(", ")}` : ""}. After you accept:`,
      `1. Create a file named \`.env\` next to \`.env.example\` and type your real value after ${names.length ? names.map((n) => `\`${n}=\``).join(" and ") : "the name"}. Kiritan never writes it.`,
      "2. Check that `.gitignore` lists `.env` (📝 Commit coach checks it for you).",
    ].join("\n");
    this.update(p, "replaced", "Replaced by the version that reads the secret from .env (below).");
    const next = this.createProposal({
      kind: p.kind, source: p.source, title: `🔑 ${p.file}: secret moved to .env`, label: p.file, plan, checks, model: p.model, files,
      run: /\.(c|m)?js$/i.test(main) ? `node --env-file=.env ${start} (the --env-file flag loads .env into process.env)` : "",
    });
    m.audit?.record("proposal.moved-to-env", { from: p.id, to: next.id, names });
    return { ok: true, id: next.id, blocked: Boolean(next.blocked) };
  }

  /** Where .env.example belongs: the nearest folder with a package.json (your project), else the file's own folder. */
  projectFolder(file) {
    const m = this.mentor;
    const key = (p) => path.resolve(p).toLowerCase();
    const stops = new Set([key(m.root), ...m.config.watchFolders.map((w) => key(path.join(m.root, w)))]);
    const tops = new Set((m.activeEditor()?.workspaceFolders ?? []).map(key));
    let dir = path.resolve(path.dirname(file));
    while (!stops.has(key(dir))) {
      if (fs.existsSync(path.join(dir, "package.json"))) return dir;
      const parent = path.dirname(dir);
      if (tops.has(key(dir)) || parent === dir) break;
      dir = parent;
    }
    return path.dirname(file);
  }

  isStale(p) {
    const editor = this.mentor.activeEditor();
    return p.files.some((f) => {
      let now = null;
      if (editor?.file === f.path && typeof editor.content === "string") now = editor.content;
      else if (fs.existsSync(f.path)) now = fs.readFileSync(f.path, "utf8");
      return (now ?? null) !== (f.before ?? null);
    });
  }

  writeFiles(p) {
    const backupDir = path.join(this.mentor.logDir, "undo", String(p.id));
    fs.mkdirSync(backupDir, { recursive: true });
    p.files.forEach((f, index) => {
      // A copy, just in case (Undo itself restores from memory). M1 Step 4 check 2: secrets are hidden BEFORE it's
      // written, like every other file under logs/: the original may be the file with a hard-coded key.
      if (f.before !== null) fs.writeFileSync(path.join(backupDir, `${index}.txt`), redactSecrets(f.before).text, "utf8");
    });
    for (const f of p.files) {
      fs.mkdirSync(path.dirname(f.path), { recursive: true });
      fs.writeFileSync(f.path, f.after, "utf8");
    }
    p.backup = backupDir;
  }

  applied(p, message, { viaEditor = false } = {}) {
    this.update(p, "applied", message);
    p.viaEditor = viaEditor;
    this.mentor.recordEvent({ kind: "code", title: `Accepted: ${p.files.map((f) => f.label).join(", ")}`, ok: p.ok, say: "Accepted" });
    // Which files changed and who wrote them (Kiritan herself, or VS Code). Never their contents.
    this.mentor.audit?.record("proposal.accepted", { id: p.id, files: p.files.map((f) => f.label), passedChecks: p.ok, writtenBy: viaEditor ? "VS Code" : "Kiritan" });
    this.mentor.emit("say", p.ok ? "Done! Run it and see." : "Done. Remember, it didn't pass every check.");
  }

  update(p, status, message) {
    p.status = status;
    p.message = message;
    this.mentor.emit("proposal", this.view(p));
    if (status !== "applying") this.mentor.info(`✍ ${message}`, status === "stale" || status === "pending" ? "warn" : "ok");
  }

  // What the window gets (the diff only; the full files stay here). Removed and unchanged lines come from
  // YOUR file, so secret-looking text in them is masked (M0 Step 2). Accept writes `after`, never the diff.
  view(p) {
    const mask = (op) => (typeof op.text === "string" ? { ...op, text: redactSecrets(op.text).text } : op);
    return {
      id: p.id, kind: p.kind, status: p.status, message: p.message ?? "", file: p.file, plan: p.plan, ok: p.ok, model: p.model,
      blocked: p.blocked ?? null,
      checks: p.checks.map(({ ok, label, output }) => ({ ok, label, output: output?.slice(0, 1500) ?? "" })),
      files: p.files.map((f) => ({ label: f.label, isNew: f.isNew, stats: f.stats, hunks: f.hunks.map(mask), notes: f.notes ?? [] })),
      packages: p.packages ?? [], run: p.run ?? "",
      canUndo: p.status === "applied" && Boolean(p.backup),
    };
  }

  // What VS Code gets: the full new content, so it can show a real diff and apply it as one undoable edit.
  editorView(p) {
    return {
      id: p.id, kind: p.kind, plan: p.plan, ok: p.ok,
      checks: p.checks.map((c) => c.label),
      files: p.files.map((f) => ({ path: f.path, label: f.label, isNew: f.isNew, after: f.after, beforeHash: f.beforeHash })),
    };
  }
}
