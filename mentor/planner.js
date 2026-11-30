// The project planner (Phase 4.6): plan like a senior engineer, then build it step by step together.
//
//   🏗 Plan a project → summary, stack, FILE TREE, DATABASE schema (SQL run in the test database first),
//   API endpoints and 4–8 small steps. "Start building" saves PLAN.md (as a proposal you accept) and opens
//   Pair mode with those steps. "🏗 Build this step" then writes each step's files, with teaching notes.
//
// New projects go in CODE_HERO/projects/<name>. If you're working in your own project open in VS Code
// (outside CODE_HERO), the plan is made INSIDE that project instead.

import path from "node:path";

import * as prompts from "./prompts.js";

export class Planner {
  constructor(mentor) {
    this.mentor = mentor;
    this.current = null; // the latest plan
    mentor.planner = this;
  }

  handle(action, payload = {}) {
    switch (action) {
      case "plan": return this.plan(payload.goal);
      case "start": return this.start();
      case "discard": return this.discard();
      default: throw new Error(`Unknown planner action: ${action}`);
    }
  }

  plan(goal) {
    const m = this.mentor;
    const text = String(goal ?? "").trim().slice(0, 600);
    if (text.length < 5) {
      const message = "Type what you want to build in the box first, like: a shopping API with products and orders, using PostgreSQL.";
      m.info(`· ${message}`, "warn");
      return { ok: false, error: message };
    }
    const existing = this.existingProject();
    m.enqueue({ type: "task", run: (signal) => this.runPlan(text, existing, signal) });
    return { ok: true };
  }

  /** Your own project open in VS Code (outside CODE_HERO): plan inside it. Otherwise null (a new project). */
  existingProject() {
    const m = this.mentor;
    const e = m.activeEditor();
    if (!e || m.isInsideRoot(e.file) || !m.editorConnected) return null;
    const norm = (p) => path.resolve(p).toLowerCase();
    const folder = (e.workspaceFolders ?? []).find((f) => {
      const rel = path.relative(norm(f), norm(e.file));
      return rel && !rel.startsWith("..") && !path.isAbsolute(rel);
    });
    return folder ? path.resolve(folder) : null;
  }

  async runPlan(goal, existingRoot, signal) {
    const m = this.mentor;
    const started = Date.now();
    const model = m.activeModel();
    // M2 Step 3: the "plan" recipe attaches NOTHING but your goal: no file, editor content, terminal output or project
    // tree. Your open project's tree needs the explicit checkbox that comes in Step 4 (D4). (Where the project is
    // BUILT is still decided here, on this laptop; that path isn't sent.)
    const bundle = m.contextFor("plan");
    m.lastContext = m.describeBundle(bundle);
    const messages = prompts.projectPlanMessages({ goal, existingTree: "", ctx: m.context(model) });
    const route = m.chooseBrain("plan", messages);
    const title = `🏗 Planning: ${goal}`.slice(0, 140);
    m.emit("job-start", { kind: "plan", title, model: m.brainLabel(route, model), brain: route.cloud ? "cloud" : "local", file: null, code: null, codeLanguage: null });
    const answer = await m.askAI({ kind: "plan", model, messages, route, signal, engineering: true, contextSize: m.config.engineeringContextSize, maxTokens: 2000 });
    const plan = prompts.parseProjectPlan(answer.raw);
    const root = existingRoot ?? path.join(m.root, "projects", plan.name);

    // Code verifies: the schema really runs in PostgreSQL (then it's undone), and the plan has real steps.
    const checks = [];
    if (plan.sql) {
      if (!m.sql) checks.push({ ok: true, label: "· Database schema not checked yet: set up the test database once (README → PostgreSQL)." });
      else {
        const result = await m.sql.check([{ name: "database schema", sql: plan.sql }]);
        if (!result.connected) checks.push({ ok: true, label: `· Database schema not checked: ${result.error}` });
        else checks.push(result.ok
          ? { ok: true, label: "✓ The database schema ran in PostgreSQL (then it was undone): it works." }
          : { ok: false, label: `⚠ The database schema has an error${result.line ? ` on line ${result.line}` : ""}: ${result.error}. Press 🏗 Plan again, or fix it in step 2.` });
      }
    }
    // M1 Step 4 (decision A): deterministic checks of the local model's plan (steps, tables, migrations, endpoints,
    // files per step, the file tree). Warnings only: you decide.
    checks.push(...prompts.planProblems(plan, goal));
    if (signal?.aborted) throw Object.assign(new Error("Cancelled"), { name: "AbortError" });

    const prose = [`SUMMARY: ${plan.summary || goal}`, ...checks.map((c) => `CHECK: ${c.label}`), plan.say ? `SAY: ${plan.say}` : ""].filter(Boolean).join("\n\n");
    const job = await m.finishJob({
      kind: "plan", title, model: answer.model, raw: prose, started, file: null, codeLanguage: null, evidence: null,
      facts: `${goal}\n${plan.summary}\n${plan.sql}\n${checks.map((c) => c.label).join("\n")}`,
      reviewMode: null, codeLineLimit: null, quiet: false, signal, proven: false, brain: answer.brain, fallbackNote: answer.fallbackNote,
    });
    this.current = { goal, plan, root, existing: Boolean(existingRoot), checks, status: "ready", createdAt: new Date().toISOString() };
    m.emit("project-plan", this.view());
    m.recordEvent({ kind: "plan", title: `Planned: ${plan.name}`, steps: plan.steps.length, endpoints: plan.endpoints.length, say: plan.say || "Planned a project" });
    return job;
  }

  /** "Start building": PLAN.md as a proposal (you accept it), and Pair mode with the plan's steps. */
  async start() {
    const m = this.mentor;
    const current = this.current;
    if (!current || current.status !== "ready") return { ok: false, error: "There's no plan waiting. Press 🏗 Plan a project first." };
    if (!m.coworker?.isWritable(path.join(current.root, "PLAN.md"))) {
      const message = "I can't write in that project folder. For a project outside CODE_HERO, connect VS Code first.";
      m.info(`· ${message}`, "warn");
      return { ok: false, error: message };
    }
    current.status = "building";
    await m.coworker.proposeFiles({
      kind: "plan",
      title: `PLAN.md for ${current.plan.name}`,
      label: m.label(current.root),
      plan: `Your project plan, saved as PLAN.md in ${m.label(current.root)}. Accept it, then press 🏗 Build this step.`,
      files: [{ path: path.join(current.root, "PLAN.md"), after: planMarkdown(current.plan, current.goal) }],
    });
    m.teacher?.startPairFromPlan(current.plan, current.root);
    m.emit("project-plan", this.view());
    return { ok: true };
  }

  discard() {
    if (this.current) this.current.status = "discarded";
    this.mentor.emit("project-plan", this.view());
    return { ok: true };
  }

  view() {
    const c = this.current;
    if (!c) return null;
    const p = c.plan;
    return {
      goal: c.goal, status: c.status, root: this.mentor.label(c.root), existing: c.existing,
      name: p.name, summary: p.summary, stack: p.stack, questions: p.questions, tree: p.tree, paths: p.paths,
      sql: p.sql, endpoints: p.endpoints, steps: p.steps, checks: c.checks, ok: c.checks.every((x) => x.ok),
    };
  }
}

/** The plan as a Markdown file you keep in the project (and can edit). */
export function planMarkdown(plan, goal = "") {
  const lines = [
    `# ${plan.name}`,
    "",
    plan.summary || goal,
    "",
    `**Stack:** ${plan.stack || "Node.js"}`,
    "",
    "## File tree",
    "",
    "```text",
    plan.tree,
    "```",
  ];
  if (plan.sql) lines.push("", "## Database (PostgreSQL)", "", "```sql", plan.sql, "```");
  if (plan.endpoints.length) lines.push("", "## API endpoints", "", ...plan.endpoints.map((e) => `- \`${e.method} ${e.path}\`: ${e.text}`));
  lines.push("", "## Steps", "", ...plan.steps.map((s, i) => `${i + 1}. [ ] ${s.text}${s.files?.length ? ` (files: ${s.files.join(", ")})` : ""}`));
  lines.push("", "_Planned with Kiritan. Build each step with 🏗 Build this step, read every diff, and commit after each step._", "");
  return lines.join("\n");
}
