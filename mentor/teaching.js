// The Teacher: Kiritan's teaching engine (Phase 3).
//
// Four ways to work together (the mode bar in the window):
//   Review  reviews your code (Learning = hints, Engineering = full A–F). The default.
//   Teach   the 8-step flow for one concept. Steps 1–4 and 8 come from hand-written cards (no AI).
//   Pair    step by step: Kiritan plans, YOU write each step, she checks it, and YOU click Next.
//   Debug   starts from a REAL error: read it, understand it, find the cause, fix it, verify by running.
// Plus the hint ladder for whatever problem you're stuck on (levels 1–5, enforced by hints.js).
//
// Everything is saved in logs/teaching.json, so a restart doesn't lose your place.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import * as prompts from "./prompts.js";
import { LEVELS, enforceLevel, canShowSolution } from "./hints.js";
import {
  getConcept, conceptName, findConceptInText, pickQuestion, getQuestion, gradeAnswer, explainErrorMessage, parseError,
} from "./curriculum.js";
import { findExercise, findStep, describeTests } from "./exercises.js";
import { analyzeCode, describeAnalysis } from "./analysis.js";
import { LANGUAGES } from "./core.js";
import { scrubDeep } from "./privacy.js";

export const TEACH_STEPS = [
  "What it is", "In simple words", "Why it exists", "A small example",
  "In your code", "Your turn", "Review your attempt", "Check yourself",
];
const MODES = ["review", "teach", "pair", "debug"];
const ERROR_TYPES = ["ReferenceError", "TypeError", "SyntaxError", "RangeError"];
// When code uses several concepts, teach the most specific one first.
const TEACH_PRIORITY = [
  "default-parameters", "template-strings", "parameters-return", "loops", "conditions", "arrays", "objects",
  "functions", "comparison", "errors", "strings", "numbers", "variables", "console-output",
];

const hashOf = (text) => crypto.createHash("sha1").update(String(text)).digest("hex");
const isJs = (file) => /JavaScript/.test(LANGUAGES[path.extname(file ?? "").toLowerCase()] ?? "");
const withoutSay = (text) => String(text).split(/\r?\n/).filter((l) => !/^[\s>*_-]*SAY[\s*_]*:/i.test(l)).join("\n").trim();

function defaultState() {
  return { mode: "review", teach: null, pair: null, debug: null, problem: null, answered: [] };
}

export class Teacher {
  constructor(mentor, { file } = {}) {
    this.mentor = mentor;
    this.file = file ?? path.join(mentor.logDir, "teaching.json");
    this.state = this.load();
    this.lastAnalysis = null;
    mentor.teacher = this;
    mentor.on("tests", (event) => this.onTests(event));
    mentor.on("job-done", (job) => this.onReviewDone(job));
    mentor.on("file-saved", ({ file: saved, hash }) => this.onSaved(saved, hash));
    mentor.on("analysis", (analysis) => {
      this.lastAnalysis = analysis;
      this.shareConceptsIfChanged();
    });
    mentor.on("editor", () => this.shareConceptsIfChanged());
  }

  // The "Your code uses" chips follow the code you're editing (no saving needed).
  shareConceptsIfChanged() {
    const key = JSON.stringify(this.currentConcepts().map((c) => c.id));
    if (key === this.lastConceptsKey) return;
    this.lastConceptsKey = key;
    this.mentor.emit("teaching", this.snapshot());
  }

  // ---------- Saving and sharing state ----------

  load() {
    try {
      return { ...defaultState(), ...JSON.parse(fs.readFileSync(this.file, "utf8")) };
    } catch {
      return defaultState();
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const { problem, ...rest } = this.state;
      const safeProblem = problem ? { ...problem, working: false } : null;
      // M0 Step 2: secrets hidden in every saved text. Paths stay exact (homePath: false): they're used
      // to find your files again after a restart.
      fs.writeFileSync(this.file, JSON.stringify(scrubDeep({ ...rest, problem: safeProblem }, { homePath: false }), null, 1));
    } catch { /* never crash because of saving */ }
  }

  changed() {
    this.save();
    this.mentor.emit("teaching", this.snapshot());
  }

  say(text) {
    if (text) this.mentor.emit("say", text);
  }

  // Phase 4: short spoken guidance. The details stay on screen; she only says the key sentence.
  sayPairStep(p) {
    const step = p.steps[p.current];
    if (step) this.say(`Step ${p.current + 1} of ${p.steps.length}: ${step.text}`);
  }

  info(message, level = "dim") {
    this.mentor.info(message, level);
  }

  /** Everything the window needs to draw the current mode. */
  snapshot() {
    const s = this.state;
    return {
      mode: s.mode,
      teach: s.teach ? this.teachView() : null,
      pair: s.pair ? { ...s.pair } : null,
      debug: s.debug ? this.debugView() : null,
      problem: s.problem ? this.problemView() : null,
      concepts: this.currentConcepts(),
    };
  }

  currentConcepts() {
    const analysis = this.mentor.activeEditor()?.analysis ?? this.lastAnalysis;
    return (analysis?.concepts ?? []).map((c) => ({ id: c.id, name: conceptName(c.id), lines: c.lines, hasCard: Boolean(getConcept(c.id)) }));
  }

  /** One entry point for the window's buttons: handle("teachNext"), handle("answerQuiz", { choice: 1 }) ... */
  handle(action, payload = {}) {
    const actions = {
      setMode: () => this.setMode(payload.mode),
      startTeach: () => this.startTeach(payload.conceptId),
      teachNext: () => this.teachNext(),
      teachBack: () => this.teachBack(),
      teachReviewAttempt: () => this.teachReviewAttempt(),
      answerQuiz: () => this.answerQuiz(payload.choice),
      anotherQuestion: () => this.anotherQuestion(),
      finishTeach: () => this.finishTeach(),
      startPair: () => this.startPair(payload.goal),
      pairCheck: () => this.pairCheck(),
      pairNext: () => this.pairNext(),
      writeStep: () => this.writePairStep(),
      pairSubmitTestPlan: () => this.pairSubmitTestPlan(payload.plan),
      endPair: () => this.endPair(),
      startDebug: () => this.startDebug(),
      debugAnswer: () => this.debugAnswer(payload.kind, payload.value),
      debugNext: () => this.debugNext(),
      debugBack: () => this.debugBack(),
      debugRecheck: () => this.debugRecheck(),
      debugReflect: () => this.debugReflect(payload.text),
      endDebug: () => this.endDebug(),
      moreHelp: () => this.moreHelp(),
      showSolution: () => this.showSolution({ confirmed: Boolean(payload.confirmed) }),
      cancelSolution: () => this.cancelSolution(),
      runTests: () => this.mentor.runTests(),
    };
    const run = actions[action];
    if (!run) throw new Error(`Unknown teaching action: ${action}`);
    run();
    return this.snapshot();
  }

  setMode(mode) {
    if (!MODES.includes(mode)) return;
    this.state.mode = mode;
    this.changed();
  }

  // ---------- Teach mode (8 steps) ----------

  /** "teach me loops" in the Ask box starts Teach mode. Returns true if it did. */
  routeQuestion(text) {
    const match = String(text).match(/^\s*(?:please\s+)?teach\s+(?:me\s+)?(?:about\s+)?(.+)/i);
    if (!match) return false;
    const concept = findConceptInText(match[1]);
    if (!concept) return false;
    return this.startTeach(concept.id);
  }

  /** "Teach me this code" from VS Code: teach the most specific concept the code uses. */
  teachFromCode(code, { file = null } = {}) {
    const found = analyzeCode(code).concepts.map((c) => c.id).filter((id) => getConcept(id));
    const chosen = TEACH_PRIORITY.find((id) => found.includes(id)) ?? found[0];
    return chosen ? this.startTeach(chosen, { file }) : false;
  }

  startTeach(conceptId, { file = null } = {}) {
    const card = getConcept(conceptId);
    if (!card) return false;
    const target = file ?? this.mentor.currentFile({ codeOnly: true }); // M2 Step 3: WorkContext's one rule (editor, else D1)
    let lines = [];
    if (target && isJs(target)) {
      try { lines = analyzeCode(this.mentor.codeFor(target)).concepts.find((c) => c.id === conceptId)?.lines ?? []; } catch { /* no file */ }
    }
    this.state.mode = "teach";
    this.state.teach = {
      conceptId,
      step: 1,
      file: target,
      fileLabel: target ? this.mentor.label(target) : null,
      lines,
      connect: { status: target ? "idle" : "none", text: "" },
      quiz: null,
      reviewed: false,
    };
    this.mentor.recordEvent({ kind: "teach", title: `Started learning ${card.name}`, conceptId, say: card.say });
    this.say(`Let's learn ${card.name.replace(/\s*\(.*\)$/, "")}. Read what it is, then press Next.`);
    this.changed();
    return true;
  }

  teachView() {
    const t = this.state.teach;
    const card = getConcept(t.conceptId);
    const view = {
      conceptId: t.conceptId, name: card.name, step: t.step, total: TEACH_STEPS.length, title: TEACH_STEPS[t.step - 1],
      steps: TEACH_STEPS, file: t.fileLabel, canBack: t.step > 1, canNext: t.step < TEACH_STEPS.length,
    };
    switch (t.step) {
      case 1:
        view.text = `You're learning **${card.name}**. ${t.lines.length
          ? `In ${t.fileLabel}, you already use it on line ${t.lines.slice(0, 6).join(", ")}.`
          : t.fileLabel ? `Your file ${t.fileLabel} doesn't use it yet. You'll try it in step 6.` : "Open a file to see it in your own code."}`;
        break;
      case 2: view.text = card.explain; break;
      case 3: view.text = card.why; break;
      case 4: view.code = card.example; view.output = card.exampleOutput; break;
      case 5:
        view.connect = t.connect;
        if (t.connect.status === "none") view.text = card.realWorld;
        else if (t.connect.status === "done") view.text = withoutSay(t.connect.text);
        break;
      case 6: {
        view.text = card.tryIt;
        const exercise = t.file ? findExercise(t.file) : null;
        const step = exercise?.meta.steps.find((s) => s.concept === t.conceptId);
        if (step) view.task = `In this lesson's exercise: ${step.title}`;
        break;
      }
      case 7:
        view.text = `Save your attempt, then press Review my attempt. I'll focus on how you used ${card.name.toLowerCase()}.`;
        view.reviewed = t.reviewed;
        view.canReview = Boolean(t.file);
        break;
      case 8:
        view.quiz = this.quizView();
        view.canNext = false;
        view.canFinish = Boolean(t.quiz?.answered);
        break;
      default: break;
    }
    return view;
  }

  quizView() {
    const quiz = this.state.teach?.quiz;
    if (!quiz) return null;
    const q = getQuestion(quiz.questionId);
    const view = { id: q.id, question: q.question, code: q.code ?? null, output: Boolean(q.output), choices: q.choices, answered: quiz.answered };
    if (quiz.answered) Object.assign(view, { choice: quiz.choice, correct: quiz.correct, answer: q.answer, explain: q.explain });
    return view;
  }

  teachNext() {
    const t = this.state.teach;
    if (!t || t.step >= TEACH_STEPS.length) return;
    t.step++;
    this.enterTeachStep(t);
    this.changed();
  }

  teachBack() {
    const t = this.state.teach;
    if (!t || t.step <= 1) return;
    t.step--;
    this.changed();
  }

  enterTeachStep(t) {
    const card = getConcept(t.conceptId);
    if (t.step === 2) this.say(card.say);
    if (t.step === 3) this.say(card.why.split(/(?<=\.)\s/)[0]);
    if (t.step === 4) this.say("Here's a small example. Guess what it prints before you read the answer.");
    if (t.step === 5 && t.connect.status === "idle") this.runConnect(t);
    if (t.step === 5 && t.connect.status === "none") this.say("Open a file in VS Code, and I'll show you this in your own code.");
    if (t.step === 6) this.say("Your turn! Try it in your own code.");
    if (t.step === 7) this.say("Save your attempt, and I'll check it with real tests and the code reader.");
    if (t.step === 8) this.say("Last step. One quick question to check yourself.");
    if (t.step === 8 && !t.quiz) t.quiz = { questionId: pickQuestion(t.conceptId, { exclude: this.state.answered }).id, answered: false };
  }

  // Step 5: the only AI step. The concept comes from the card; the AI only connects it to YOUR code.
  runConnect(session) {
    const card = getConcept(session.conceptId);
    session.connect = { status: "working", text: "" };
    this.mentor.enqueue({
      type: "task",
      run: async (signal) => {
        const m = this.mentor;
        const model = m.activeModel();
        const ctx = m.context(model);
        const build = (numberedCode) => prompts.teachConnectMessages({ concept: card, fileLabel: session.fileLabel, numberedCode, conceptLines: session.lines, ctx });
        // M2 Step 3: the "teach" recipe: that file's window, around the lines that use the concept.
        const lines = session.lines?.length ? session.lines : null;
        const bundle = m.contextFor("teach", {
          file: session.file, center: lines ? [Math.min(...lines), Math.max(...lines)] : null,
          contextTokens: m.config.contextSize, answerTokens: m.answerTokensFor(model), reserveText: m.promptChars(build("")),
        });
        const code = typeof bundle.file?.content === "string" ? bundle.file.content : "";
        m.lastContext = m.describeBundle(bundle);
        const job = await m.talkToAI({
          title: `Teach: ${card.name} in your code`,
          kind: "teach",
          model,
          messages: build(bundle.code?.text ?? ""),
          file: session.file,
          code,
          codeLanguage: LANGUAGES[path.extname(session.file).toLowerCase()] ?? "code",
          facts: `${code}\n${card.explain}\n${card.why}`,
          codeLineLimit: 3,
          signal,
        });
        if (this.state.teach === session) {
          session.connect = { status: "done", text: job.answer };
          this.changed();
        }
      },
    }).then((result) => {
      if (result.status !== "done" && this.state.teach === session && session.connect.status === "working") {
        session.connect = { status: "idle", text: "" };
        this.changed();
      }
    });
  }

  // Step 7: a normal Learning review, focused on this concept.
  teachReviewAttempt() {
    const t = this.state.teach;
    if (!t?.file) {
      this.info("· Open your file in VS Code (or save it in lessons/) first.", "warn");
      return;
    }
    this.mentor.reviewFile(t.file, { reviewMode: "learning", focus: t.conceptId }).then((result) => {
      if (result.status === "done" && this.state.teach === t) {
        t.reviewed = true;
        this.changed();
      }
    });
  }

  // Step 8: graded by code, not by the AI.
  answerQuiz(choice) {
    const t = this.state.teach;
    if (!t?.quiz || t.quiz.answered) return;
    const grade = gradeAnswer(t.quiz.questionId, choice);
    t.quiz = { ...t.quiz, answered: true, choice: Number(choice), correct: grade.correct };
    if (!this.state.answered.includes(grade.questionId)) this.state.answered = [...this.state.answered, grade.questionId].slice(-300);
    const card = getConcept(t.conceptId);
    this.mentor.recordEvent({
      kind: "quiz",
      title: `Quiz: ${card.name}`,
      conceptId: t.conceptId,
      questionId: grade.questionId,
      correct: grade.correct,
      say: grade.correct ? "Correct" : "Not quite",
    });
    this.say(grade.correct ? "Correct! Well reasoned." : `Not quite. ${grade.explain.split(/(?<=\.)\s/)[0]}`);
    this.changed();
  }

  anotherQuestion() {
    const t = this.state.teach;
    if (!t || t.step !== 8) return;
    t.quiz = { questionId: pickQuestion(t.conceptId, { exclude: this.state.answered }).id, answered: false };
    this.changed();
  }

  finishTeach() {
    const t = this.state.teach;
    if (!t) return;
    const card = getConcept(t.conceptId);
    this.mentor.recordEvent({ kind: "teach", title: `Finished ${card.name}`, conceptId: t.conceptId, completed: true, quizCorrect: t.quiz?.correct ?? null, say: `Finished ${card.name}` });
    this.state.teach = null;
    this.state.mode = "review";
    this.changed();
  }

  // ---------- Pair mode ----------

  startPair(goal, { file = null } = {}) {
    // The file you're working on: the active VS Code window's, or the one saved this session (M2 Step 3: one rule).
    const target = file ?? this.mentor.currentFile({ codeOnly: true });
    const exercise = target ? findExercise(target) : null;
    const base = {
      goal: String(goal ?? "").trim(),
      file: target,
      fileLabel: target ? this.mentor.label(target) : null,
      current: 0,
      feedback: null,
      finished: false,
      testPlan: null,
      testFeedback: null,
    };
    this.state.mode = "pair";
    if (exercise) {
      // An exercise already has hand-written steps, and its tests decide when a step works.
      this.state.pair = {
        ...base,
        goal: base.goal || exercise.meta.title,
        exerciseId: exercise.meta.id,
        steps: exercise.meta.steps.map((s, i) => ({ id: s.id, text: s.title, status: i === 0 ? "doing" : "todo" })),
        plan: { status: "done", source: "exercise" },
      };
      this.mentor.recordEvent({ kind: "pair", title: `Pair session: ${this.state.pair.goal}`, say: "Pair session started" });
      this.sayPairStep(this.state.pair);
      this.changed();
      return;
    }
    if (!base.goal) {
      this.info("· Tell me what you want to build first.", "warn");
      return;
    }
    const session = { ...base, exerciseId: null, steps: [], plan: { status: "working" } };
    this.state.pair = session;
    this.mentor.recordEvent({ kind: "pair", title: `Pair session: ${session.goal}`, say: "Pair session started" });
    this.changed();
    this.mentor.enqueue({
      type: "task",
      run: async (signal) => {
        const m = this.mentor;
        const model = m.activeModel();
        const ctx = m.context(model);
        const build = (numberedCode, fileLabel) => prompts.guidedSessionMessages({ goal: session.goal, fileLabel, numberedCode, ctx });
        // M2 Step 3: the "pair" recipe: the goal, plus that file's window (or the goal alone).
        const bundle = target ? m.contextFor("pair", {
          file: target, contextTokens: m.config.contextSize, answerTokens: m.answerTokensFor(model), reserveText: m.promptChars(build("", session.fileLabel ?? "")),
        }) : null;
        const code = bundle?.code ? bundle.file.content : "";
        if (bundle) m.lastContext = m.describeBundle(bundle);
        const job = await m.talkToAI({
          title: `Pair: planning "${session.goal}"`,
          kind: "pair",
          model,
          messages: build(bundle?.code?.text ?? "", code ? session.fileLabel : ""),
          facts: `${session.goal}\n${code}`,
          codeLineLimit: 3,
          signal,
        });
        if (this.state.pair !== session) return;
        const plan = prompts.parsePlan(job.answer);
        session.steps = (plan.steps.length ? plan.steps : [session.goal]).map((text, i) => ({ text, status: i === 0 ? "doing" : "todo" }));
        session.plan = { status: "done", source: "ai", summary: plan.goal, concepts: plan.concepts, firstStep: plan.firstStep };
        this.changed();
      },
    }).then((result) => {
      if (result.status !== "done" && this.state.pair === session && session.plan.status === "working") {
        session.plan = { status: "failed" };
        this.changed();
      }
    });
  }

  // Checks ONLY the current step. With an exercise, the tests decide; otherwise the AI gives feedback
  // (it's an opinion, so YOU decide when to move on).
  pairCheck() {
    const p = this.state.pair;
    if (!p || p.finished || !p.steps.length) return;
    if (!p.file) {
      this.info("· Open the file you're working on in VS Code (or save it in lessons/ or projects/) first.", "warn");
      return;
    }
    const index = p.current;
    const step = p.steps[index];
    p.feedback = { status: "working" };
    this.changed();
    this.mentor.enqueue({
      type: "task",
      run: async (signal) => {
        const code = this.mentor.codeFor(p.file);
        let factsText = "";
        if (p.exerciseId) {
          const tests = await this.mentor.testsFor(p.file, code, signal);
          this.mentor.emitTests(p.file, tests);
          const mine = tests.result.tests.filter((t) => t.step === step.id);
          if (mine.length && mine.every((t) => t.ok)) {
            p.feedback = { status: "done", verdict: "yes", proven: true, text: `✓ The tests for this step pass (${mine.length}/${mine.length}). Press Next step when you're ready.` };
            this.say("The tests for this step pass!");
            this.changed();
            return;
          }
          factsText = describeTests(tests.result, tests.exercise);
        }
        const m = this.mentor;
        const model = m.activeModel();
        const ctx = m.context(model);
        const build = (numberedCode) => prompts.pairCheckMessages({ goal: p.goal, step: step.text, index: index + 1, total: p.steps.length, fileLabel: p.fileLabel, numberedCode, factsText, ctx });
        // M2 Step 3: the tests above ran on the whole file; the prompt gets the "pair" recipe's window of it.
        const bundle = m.contextFor("pair", { file: p.file, contextTokens: m.config.contextSize, answerTokens: m.answerTokensFor(model), reserveText: m.promptChars(build("")) });
        m.lastContext = m.describeBundle(bundle);
        const job = await m.talkToAI({
          title: `Pair: checking step ${index + 1}`,
          kind: "pair",
          model,
          messages: build(bundle.code?.text ?? ""),
          file: p.file,
          code,
          codeLanguage: LANGUAGES[path.extname(p.file).toLowerCase()] ?? "code",
          facts: `${code}\n${factsText}`,
          codeLineLimit: 3,
          proven: false,
          signal,
        });
        if (this.state.pair !== p) return;
        p.feedback = { status: "done", verdict: prompts.parseStepVerdict(job.answer), proven: false, text: withoutSay(job.answer) };
        this.changed();
      },
    }).then((result) => {
      if (result.status !== "done" && this.state.pair === p && p.feedback?.status === "working") {
        p.feedback = null;
        this.changed();
      }
    });
  }

  /** Phase 4.6: Pair mode from a project plan (🏗 Plan a project → Start building). */
  startPairFromPlan(plan, root) {
    this.state.mode = "pair";
    this.state.pair = {
      goal: plan.summary || plan.name,
      file: null,
      fileLabel: this.mentor.label(root),
      root,
      projectPlan: plan,
      current: 0,
      feedback: null,
      finished: false,
      testPlan: null,
      testFeedback: null,
      exerciseId: null,
      steps: plan.steps.map((s, i) => ({ text: s.text, files: s.files ?? [], status: i === 0 ? "doing" : "todo" })),
      plan: { status: "done", source: "planner" },
    };
    this.mentor.recordEvent({ kind: "pair", title: `Building ${plan.name} (${plan.steps.length} steps)`, say: "Building a planned project" });
    this.sayPairStep(this.state.pair);
    this.changed();
  }

  /** Phase 4.5: Kiritan writes the current Pair step for you (in lessons/ she asks first). */
  writePairStep() {
    const p = this.state.pair;
    if (!p || p.finished || !p.steps.length || !this.mentor.coworker) return;
    if (p.root && p.projectPlan) {
      this.mentor.coworker.requestBuild({ root: p.root, plan: p.projectPlan, stepIndex: p.current });
      return;
    }
    const step = p.steps[p.current];
    this.mentor.coworker.request({
      kind: "step",
      file: p.file ?? null,
      instruction: `Our goal: ${p.goal}. Step ${p.current + 1} of ${p.steps.length}: ${step.text}`,
    });
  }

  pairNext() {
    const p = this.state.pair;
    if (!p || p.finished || !p.steps.length) return;
    p.steps[p.current].status = "done";
    this.mentor.recordEvent({ kind: "pair", title: `Pair step done: ${p.steps[p.current].text}`, step: p.current + 1, verified: Boolean(p.feedback?.proven), say: "Step done" });
    p.current++;
    p.feedback = null;
    if (p.current >= p.steps.length) {
      p.finished = true;
      this.say("All steps done! Now, how would you test it?");
    } else {
      p.steps[p.current].status = "doing";
      this.sayPairStep(p);
    }
    this.changed();
  }

  pairSubmitTestPlan(plan) {
    const p = this.state.pair;
    const text = String(plan ?? "").trim();
    if (!p?.finished || !text) return;
    p.testPlan = text;
    p.testFeedback = { status: "working" };
    this.changed();
    this.mentor.enqueue({
      type: "task",
      run: async (signal) => {
        const model = this.mentor.activeModel();
        const job = await this.mentor.talkToAI({
          title: "Pair: your test plan",
          kind: "pair",
          model,
          messages: prompts.testPlanMessages({ goal: p.goal, plan: text, ctx: this.mentor.context(model) }),
          facts: `${p.goal}\n${text}`,
          codeLineLimit: 8,
          signal,
        });
        if (this.state.pair !== p) return;
        p.testFeedback = { status: "done", text: withoutSay(job.answer) };
        this.mentor.recordEvent({ kind: "pair", title: "Test plan reviewed", say: "Test plan reviewed" });
        this.changed();
      },
    });
  }

  endPair() {
    if (!this.state.pair) return;
    this.state.pair = null;
    this.state.mode = "review";
    this.changed();
  }

  // ---------- Debug mode ----------

  /** Starts from a real error: running your file, a failed terminal command, or VS Code's error list. */
  startDebug() {
    const m = this.mentor;
    return m.enqueue({
      type: "task",
      run: async (signal) => {
        // M2 Step 3: the "debug" recipe. 1. The active window's code file (else the one saved this session), run
        // FRESH (C3: Debug never uses a cached check). 2. Else an eligible failed terminal run (D2), paired with the
        // file ITS error points to (inside that run's workspace), never with an unrelated open file. 3. Else VS Code's
        // error in the open file.
        const bundle = m.contextFor("debug", { codeTypes: m.config.fileTypes });
        const file = bundle.file?.file ?? null;
        const code = typeof bundle.file?.content === "string" ? bundle.file.content : null;
        let error = null;
        let source = "";
        let debugFile = null;
        let debugCode = "";
        if (code !== null) {
          const evidence = await m.checkFile(file, signal, code);
          const crashed = (evidence.syntax && !evidence.syntax.ok) || (evidence.run && !evidence.run.ok);
          if (crashed) {
            error = parseError(evidence.run?.output ?? evidence.syntax?.output ?? "");
            source = "run";
            debugFile = file;
            debugCode = code;
          }
        }
        if (!error && bundle.terminal) {
          error = parseError(bundle.terminal.run.output);
          if (error) {
            source = "terminal";
            const target = m.errorFileFor(bundle.terminal.run);
            debugFile = target?.file ?? null;
            debugCode = target?.content ?? "";
          }
        }
        if (!error && bundle.file?.from === "editor") {
          const d = bundle.problems.find((x) => x.severity === "error");
          if (d) {
            error = { type: "Editor problem", message: d.message, line: d.line, file: path.basename(file) };
            source = "editor";
            debugFile = file;
            debugCode = code ?? "";
          }
        }
        if (!error) {
          this.info("· I don't see an error to debug right now. Run your code first (or use Review).", "warn");
          return;
        }
        m.lastContext = m.describeBundle(bundle);
        this.beginDebug({ file: debugFile, code: debugCode, error, source });
        if (source === "terminal" && !debugFile) {
          this.state.debug.note = "The error points to a file I can't use here (it isn't in this window's workspace, or I can't read it), so I can't re-run it for you in step 4. Fix it, then run your command again.";
          this.changed();
        }
      },
    });
  }

  beginDebug({ file, code, error, source }) {
    const codeLines = String(code).split(/\r?\n/);
    this.state.mode = "debug";
    this.state.debug = {
      file,
      fileLabel: file ? this.mentor.label(file) : null,
      error,
      source,
      step: 1,
      answers: {},
      lineText: error.line ? (codeLines[error.line - 1] ?? "").trim() : "",
      verified: false,
      note: "",
      reflection: "",
      codeNote: this.codeReaderNote(file, code, error),
    };
    this.state.problem = {
      key: `debug:${file}:${error.type}:${error.message}`,
      kind: "debug",
      file,
      title: `${error.type}: ${error.message}`,
      description: `${error.type}: ${error.message}${error.line ? ` (line ${error.line})` : ""}`,
      level: 0,
      hints: [],
      attempts: 0,
      lastHash: hashOf(code),
    };
    this.mentor.recordEvent({ kind: "debug", title: `Debugging ${error.type}`, errorType: error.type, say: `Let's debug this ${error.type}` });
    this.say(`Let's debug it together. First, read the error.`);
    this.changed();
  }

  // What Kiritan's code reader (no AI) found on the error's line.
  codeReaderNote(file, code, error) {
    if (!file || !isJs(file) || !code) return "";
    const a = analyzeCode(code);
    const near = a.mistakes.filter((m) => !error.line || (m.lines ?? [m.line]).includes(error.line) || m.line === error.line);
    return near.length ? `Kiritan's code reader also noticed: ${near.map((m) => m.message).join(" ")}` : "";
  }

  debugView() {
    const d = this.state.debug;
    const view = {
      step: d.step, total: 5, file: d.fileLabel, error: d.error, source: d.source, lineText: d.lineText,
      verified: d.verified, note: d.note, answers: d.answers,
      titles: ["Read the error", "What it means", "Find the cause", "Fix it and check", "Remember it"],
    };
    if (d.step === 1) {
      view.askType = ERROR_TYPES.includes(d.error.type);
      view.typeChoices = view.askType ? [...new Set([d.error.type, ...ERROR_TYPES])].slice(0, 3).sort() : [];
      view.askLine = Boolean(d.error.line);
      view.canNext = (!view.askType || Boolean(d.answers.type)) && (!view.askLine || Boolean(d.answers.line));
    }
    if (d.step === 2) {
      const { card, pattern } = explainErrorMessage(d.error.type, d.error.message);
      view.card = card ? { meaning: card.meaning, causes: card.causes, howToFind: card.howToFind } : null;
      view.pattern = pattern?.explain ?? null;
      view.codeNote = d.codeNote;
      view.canNext = true;
    }
    if (d.step === 3) view.canNext = true;
    if (d.step === 4) view.canNext = d.verified;
    return view;
  }

  debugAnswer(kind, value) {
    const d = this.state.debug;
    if (!d || d.step !== 1) return;
    if (kind === "type") {
      const correct = value === d.error.type;
      d.answers.type = {
        value, correct,
        feedback: correct
          ? `Yes! The type is the first word of the error line: ${d.error.type}.`
          : `Not quite. Find the line that looks like "${d.error.type}: ${d.error.message}". The word before the colon is the type.`,
      };
    }
    if (kind === "line") {
      const n = Number(value);
      const correct = n === d.error.line;
      d.answers.line = {
        value: n, correct,
        feedback: correct
          ? `Yes. "${d.error.file}:${d.error.line}" means the file ${d.error.file}, line ${d.error.line}.`
          : `Look for "${d.error.file}:${d.error.line}" in the error. The number after the colon is the line.`,
      };
    }
    if (d.answers.type || d.answers.line) {
      this.mentor.recordEvent({ kind: "debug-read", title: `Read the error (${kind})`, errorType: d.error.type, correct: Boolean(d.answers[kind]?.correct), say: d.answers[kind]?.correct ? "Correct" : "Not quite" }, { emit: false });
      if (d.answers[kind]) this.say(d.answers[kind].correct ? "Correct!" : "Not quite. Look at the error again.");
    }
    this.changed();
  }

  debugNext() {
    const d = this.state.debug;
    if (!d || d.step >= 5) return;
    if (d.step === 4 && !d.verified) return; // "fixed" only after a real rerun
    d.step++;
    if (d.step === 2) {
      const { card, pattern } = explainErrorMessage(d.error.type, d.error.message);
      this.say(pattern?.explain?.split(/(?<=\.)\s/)[0] ?? card?.meaning ?? `Let's find out what ${d.error.type} means.`);
    }
    if (d.step === 3) this.say(d.error.line ? `Now find the cause. Look at line ${d.error.line} and ask: why does this break?` : "Now find the cause. Which line breaks?");
    if (d.step === 4) this.say("Change your code and save it. I'll run it again.");
    if (d.step === 5) this.say("Last step. What will you remember next time?");
    this.changed();
  }

  debugBack() {
    const d = this.state.debug;
    if (!d || d.step <= 1) return;
    d.step--;
    this.changed();
  }

  /** Runs the code again. Only a real, clean run counts as fixed. */
  debugRecheck() {
    const d = this.state.debug;
    if (!d?.file) return;
    this.mentor.enqueue({
      type: "task",
      run: async (signal) => {
        const code = this.mentor.codeFor(d.file); // validated editor content or CODE_HERO's disk; always run fresh (C3)
        const evidence = await this.mentor.checkFile(d.file, signal, code);
        if (this.state.debug !== d) return;
        const ran = evidence.run ? evidence.run.ok : evidence.syntax?.ok;
        if (ran) {
          d.verified = true;
          d.step = 5;
          d.note = evidence.run ? "✓ I ran your code again: it runs with no errors now. You fixed it!" : "✓ The syntax check passes now.";
          if (this.state.problem?.kind === "debug") this.state.problem = null;
          this.mentor.recordEvent({ kind: "debug", title: `Fixed ${d.error.type}`, errorType: d.error.type, verified: true, say: "Fixed and verified" });
          this.say("It runs now. You fixed it!");
          this.changed();
          return;
        }
        const next = parseError(evidence.run?.output ?? evidence.syntax?.output ?? "");
        if (next && (next.type !== d.error.type || next.message !== d.error.message)) {
          this.say("A different error now. That's progress! Let's read the new one.");
          this.beginDebug({ file: d.file, code, error: next, source: "run" });
          this.state.debug.note = `A different error now (that's progress!): ${next.type}: ${next.message}`;
          this.changed();
          return;
        }
        d.note = "Still the same error. Check the line again, or ask for more help.";
        this.changed();
      },
    });
  }

  debugReflect(text) {
    const d = this.state.debug;
    if (!d) return;
    d.reflection = String(text ?? "").trim().slice(0, 500);
    this.mentor.recordEvent({ kind: "debug", title: "Reflection", errorType: d.error.type, reflection: d.reflection, say: "Saved your note" });
    this.endDebug();
  }

  endDebug() {
    if (!this.state.debug) return;
    this.state.debug = null;
    if (this.state.problem?.kind === "debug") this.state.problem = null;
    this.state.mode = "review";
    this.changed();
  }

  // ---------- The hint ladder ----------

  problemView() {
    const p = this.state.problem;
    const next = Math.min(4, p.level + 1);
    return {
      key: p.key, kind: p.kind, title: p.title, level: p.level, levelName: LEVELS[p.level]?.name ?? null,
      nextLevel: p.level < 4 ? next : null, nextLevelName: p.level < 4 ? LEVELS[next].name : null,
      hints: p.hints, attempts: p.attempts, working: Boolean(p.working), needsConfirm: Boolean(p.needsConfirm),
      canSolution: canShowSolution(p), solutionShown: p.level >= 5,
    };
  }

  /** 💡 More help: the next level (1-4). Hand-written hints are used when they exist (no AI). */
  moreHelp() {
    const p = this.state.problem;
    if (!p) {
      this.info("· There's no problem to help with right now. Save your code or run the tests first.");
      return;
    }
    if (p.working) return;
    if (p.level >= 4) {
      this.info("· You've seen every hint. Try it now, or press Show solution.");
      return;
    }
    const level = p.level + 1;
    const curated = this.curatedHint(p, level);
    if (curated) this.addHint(p, level, curated, "curated");
    else this.aiHint(p, level);
  }

  /** Level 5: only after an attempt, or after you confirm. */
  showSolution({ confirmed = false } = {}) {
    const p = this.state.problem;
    if (!p || p.working || p.level >= 5) return;
    if (!canShowSolution(p, { confirmed })) {
      p.needsConfirm = true;
      this.changed();
      return;
    }
    p.needsConfirm = false;
    p.solutionWithoutAttempt = p.attempts === 0;
    if (p.kind === "exercise") {
      const step = findStep(findExercise(p.file), p.stepId);
      this.addHint(p, 5, `\`\`\`js\n${step.solution}\n\`\`\`\n\n${step.solutionExplain}`, "curated");
      return;
    }
    this.aiHint(p, 5);
  }

  cancelSolution() {
    if (!this.state.problem) return;
    this.state.problem.needsConfirm = false;
    this.changed();
  }

  curatedHint(p, level) {
    if (p.kind === "exercise") return findStep(findExercise(p.file), p.stepId)?.hints[level - 1] ?? null;
    if (p.kind === "debug" && this.state.debug) {
      const { error, lineText } = this.state.debug;
      const name = error.message.match(/^(\S+) is not defined/)?.[1];
      if (level === 1 && name) {
        return `Line ${error.line}${lineText ? ` (${lineText})` : ""} uses \`${name}\`. Where in your file is \`${name}\` created? If it isn't created anywhere, what did you mean to use instead?`;
      }
      if (level === 2) {
        const { card, pattern } = explainErrorMessage(error.type, error.message);
        if (card) return `${pattern?.explain ?? card.meaning} Common causes: ${card.causes.join("; ")}.`;
      }
    }
    return null;
  }

  addHint(p, level, text, source, extra = {}) {
    p.level = level;
    p.working = false;
    p.hints = [...p.hints, { level, levelName: LEVELS[level].name, text: withoutSay(text), source, ...extra }];
    this.mentor.recordEvent({
      kind: "hint",
      title: `Hint ${level}/5: ${p.title}`.slice(0, 160),
      level,
      problemKind: p.kind,
      source,
      withoutAttempt: level === 5 ? Boolean(p.solutionWithoutAttempt) : undefined,
      say: `Hint level ${level}`,
    });
    this.mentor.emit("hint", { level, levelName: LEVELS[level].name, text: withoutSay(text), source });
    this.say(level === 1 && source === "curated" ? withoutSay(text) : `Here's hint ${level}: ${LEVELS[level].name.toLowerCase()}.`);
    this.changed();
  }

  // AI hint for problems without hand-written hints. hints.js removes anything above the level.
  aiHint(p, level) {
    p.working = true;
    this.changed();
    this.mentor.enqueue({
      type: "task",
      run: async (signal) => {
        const m = this.mentor;
        const code = m.codeFor(p.file);
        const model = m.activeModel();
        const ctx = m.context(model);
        const analysis = isJs(p.file) ? analyzeCode(code) : null;
        const factsText = [p.description, analysis ? describeAnalysis(analysis, conceptName) : ""].filter(Boolean).join("\n");
        const build = (numberedCode) => prompts.hintMessages({ level, problem: p.description, fileLabel: m.label(p.file), numberedCode, factsText, previous: p.hints, ctx });
        // M2 Step 3: the "hint" recipe: that file's window.
        const bundle = m.contextFor("hint", { file: p.file, contextTokens: m.config.contextSize, answerTokens: m.answerTokensFor(model), reserveText: m.promptChars(build("")) });
        m.lastContext = m.describeBundle(bundle);
        const job = await m.talkToAI({
          title: `Hint ${level}/5: ${LEVELS[level].name}`,
          kind: "hint",
          model,
          messages: build(bundle.code?.text ?? ""),
          file: p.file,
          code,
          codeLanguage: LANGUAGES[path.extname(p.file).toLowerCase()] ?? "code",
          facts: `${code}\n${factsText}`,
          signal,
          transform: (text) => {
            const r = enforceLevel(text, level);
            return { text: r.text, notes: r.removed ? [`Hint level ${level}: removed ${r.removed} part(s) that gave away too much.`] : [] };
          },
        });
        if (this.state.problem !== p) return;
        let check = null;
        const block = level === 5 ? job.answer.match(/```[\w-]*\n([\s\S]*?)```/) : null;
        if (block && isJs(p.file)) check = (await this.mentor.checkSuggestedCode(block[1], p.file, signal)).label;
        this.addHint(p, level, job.answer, "ai", { notes: job.notes, check });
      },
    }).then((result) => {
      if (result.status !== "done" && this.state.problem === p && p.working) {
        p.working = false;
        this.changed();
      }
    });
  }

  // ---------- Following what happens ----------

  // Exercise tests decide the problem: the first failing step. All passing clears it.
  onTests({ path: file, result }) {
    if (!result?.ran || this.state.debug) return;
    const exercise = findExercise(file);
    if (!exercise) return;
    const p = this.state.problem;
    if (!result.firstFailingStep) {
      if (p?.kind === "exercise" && p.file === file) {
        this.state.problem = null;
        this.say("All the tests pass!");
        this.changed();
      }
      return;
    }
    const step = findStep(exercise, result.firstFailingStep);
    const failing = result.tests.filter((t) => t.step === step.id && !t.ok);
    const description = `Exercise "${exercise.meta.title}", step "${step.title}". Failing tests:\n${failing.map((t) => `- ${t.name}: ${t.message}`).join("\n")}`;
    const key = `exercise:${exercise.meta.id}:${step.id}`;
    if (p?.key === key) {
      p.description = description;
      this.changed();
      return;
    }
    this.state.problem = { key, kind: "exercise", file, exerciseId: exercise.meta.id, stepId: step.id, title: step.title, description, level: 0, hints: [], attempts: 0, lastHash: null };
    this.changed();
  }

  // A Learning review's FIX becomes the problem (for files without exercise tests).
  onReviewDone(job) {
    if (job.kind !== "review" || job.reviewMode === "engineering" || !job.path || this.state.debug) return;
    if (findExercise(job.path)) return; // tests decide for exercises
    const fix = job.sections?.fix ?? "";
    const p = this.state.problem;
    if (!fix || /nothing major/i.test(fix)) {
      if (p?.kind === "review" && p.file === job.path) {
        this.state.problem = null;
        this.changed();
      }
      return;
    }
    // Same file and same line = same problem, even if the AI words it differently.
    const key = `review:${job.path}:${job.fixLine ?? fix.toLowerCase().replace(/[^a-z]/g, "").slice(0, 30)}`;
    if (p?.key === key) return;
    this.state.problem = { key, kind: "review", file: job.path, title: `Fix: ${fix.split("\n")[0].slice(0, 90)}`, description: fix, level: 0, hints: [], attempts: 0, lastHash: null };
    this.changed();
  }

  // Every changed save of the problem's file is an attempt. Debug re-runs automatically.
  onSaved(file, hash) {
    const p = this.state.problem;
    if (p && p.file === file && hash !== p.lastHash) {
      p.attempts++;
      p.lastHash = hash;
      this.changed();
    }
    const d = this.state.debug;
    if (d && d.file === file && d.step >= 3 && !d.verified) this.debugRecheck();
  }
}
