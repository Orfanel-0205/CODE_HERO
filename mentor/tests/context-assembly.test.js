// M2 Step 3: context assembly (WorkContext.assemble), task recipes, budgets, truncation and the lesson-check cache.
// Unit tests use WorkContext directly with a fake clock and real temp files; integration tests use a real Mentor with
// the fake Ollama (and the network guard), so every prompt can be read back. No sleeps, no timing luck.

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  WorkContext, RECIPES, SOURCE_CAPS, CHARS_PER_TOKEN, BUDGET_SAFETY, MAX_CHECK_CACHE, estimateTokens, windowCode, clipText,
} from "../workcontext.js";
import { summarizeEvidence, describeEvidence, provedWorking, verifyFile } from "../verify.js";
import { Teacher } from "../teaching.js";
import { Planner } from "../planner.js";
import { CoWorker } from "../cowork.js";
import { startFakeOllama, lastUserMessage } from "./helpers/fake-ollama.js";
import { makeMentor, waitFor } from "./helpers/mentor-setup.js";

const T0 = 1_700_000_000_000;
const MINUTE = 60_000;
const read = (f) => fs.readFileSync(f, "utf8");

// ---------------- Unit setup: a WorkContext with an editor, a saved file and a failed run ----------------

function unit(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-ctx-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let clock = T0;
  const wc = new WorkContext({ root, now: () => clock });
  const write = (rel, text) => {
    const file = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const A = (task, opts = {}) => wc.assemble(task, { read, contextTokens: 4096, answerTokens: 500, ...opts });
  /** The old extension's context (legacy is the active source while no protocol-2 window connected). */
  const everything = () => {
    const project = path.join(root, "projects", "shop");
    const editorFile = write("projects/shop/app.js", "const EDITOR_MARKER = 1;\nconsole.log(EDITOR_MARKER);\n");
    const saved = write("lessons/01/saved.js", "const SAVED_MARKER = 1;\n");
    wc.noteSaved(saved);
    wc.receiveContext({
      file: editorFile, content: read(editorFile), workspaceFolders: [project],
      selection: { startLine: 1, endLine: 1, text: "const EDITOR_MARKER = 1;" }, cursor: { line: 2, character: 1 },
      diagnostics: [{ line: 2, severity: "error", message: "PROBLEM_MARKER" }],
    });
    const { run } = wc.addTerminalRun({ commandLine: "node app.js", cwd: project, exitCode: 1, output: "TERMINAL_MARKER failed" });
    return { project, editorFile, saved, run };
  };
  return { wc, root, write, A, everything, tick: (ms) => { clock += ms; } };
}

const allText = (b) => JSON.stringify([b.code?.text, b.selection?.text, b.problems, b.terminal?.output, b.lesson?.text, b.file?.content && b.included.includes("file") ? "(file attached)" : ""]);

// ======================= 1. Recipes =======================

test("every recipe attaches only the sources it may, whatever a runner offers it (table over all 16 tasks)", (t) => {
  const { A, everything } = unit(t);
  const ctx = everything();
  for (const [task, recipe] of Object.entries(RECIPES)) {
    const b = A(task, {
      file: ctx.editorFile, errorFile: ctx.editorFile, run: ctx.run, lessonText: "LESSON_MARKER",
      selection: { startLine: 1, endLine: 1, text: "const EDITOR_MARKER = 1;" }, problem: { line: 2, message: "PROBLEM_MARKER" },
    });
    for (const source of b.included) assert.ok(recipe.sources.includes(source), `${task}: "${source}" isn't in its recipe`);
    if (!recipe.sources.includes("terminal")) assert.equal(b.terminal, null, `${task}: no terminal`);
    if (!recipe.sources.includes("problems")) assert.deepEqual(b.problems, [], `${task}: no problems`);
    if (!recipe.sources.includes("file")) assert.equal(b.code, null, `${task}: no file content in the prompt`);
    if (!recipe.sources.includes("selection")) assert.equal(b.selection, null, `${task}: no selection`);
    if (!recipe.sources.includes("lesson")) assert.equal(b.lesson, null, `${task}: no lesson text`);
  }
  for (const task of ["general", "plan", "screenshot", "watch"]) {
    const b = A(task, { file: ctx.editorFile, run: ctx.run });
    assert.deepEqual([b.file, b.code, b.terminal, b.selection, b.problems, b.included], [null, null, null, null, [], []], `${task}: nothing at all`);
  }
  assert.throws(() => A("a-task-nobody-knows"), /Unknown task/, "an unknown task gets nothing (fail closed)");
});

test("the recipes say what the plan says (docs/m2-plan.md, 'What each task attaches')", () => {
  assert.deepEqual(RECIPES.general.sources, []);
  assert.deepEqual(RECIPES.plan.sources, [], "the planner: only your goal until the Step 4 checkbox");
  assert.deepEqual(RECIPES.question.files, ["editor", "saved"], "a typed question: the live file, else D1, never a guess");
  assert.equal(RECIPES.question.check, "cached", "typed questions are the ONLY task with a cached check (C3)");
  for (const task of Object.keys(RECIPES)) if (task !== "question") assert.notEqual(RECIPES[task].check, "cached", task);
  for (const task of ["review", "debug"]) assert.equal(RECIPES[task].check, "fresh");
  for (const task of ["explain", "review", "code", "teach", "pair"]) assert.ok(!RECIPES[task].sources.includes("terminal"), `${task}: never the terminal`);
  assert.deepEqual(RECIPES.terminal.files, ["error"], "terminal: the file the error points to, nothing else");
  assert.equal(RECIPES.code.wholeFile, true, "Code with me gets the whole file or refuses");
});

// ======================= 2–4. Which file, which terminal run =======================

test("a typed question: the active window's live file; without one, the file saved this session; with neither, no file", (t) => {
  const { wc, A, everything } = unit(t);
  const ctx = everything();
  assert.equal(A("question").file.file, ctx.editorFile);
  assert.equal(A("question").file.chosen, "editor");
  wc.simulateConnection(false); // VS Code went silent
  const saved = A("question");
  assert.equal(saved.file.file, ctx.saved);
  assert.equal(saved.file.chosen, "saved");
  assert.ok(saved.excluded.some((e) => e.source === "file:editor"), "it says why the editor wasn't used");
  fs.rmSync(ctx.saved);
  const none = A("question");
  assert.equal(none.file, null);
  assert.deepEqual(none.excluded.map((e) => e.source), ["file:editor", "file:saved"]);
});

test("a failed run is attached only for the active window's workspace, within 10 minutes; exactly 10 minutes still counts", (t) => {
  const { wc, A, everything, tick } = unit(t);
  everything();
  assert.match(A("question").terminal.output, /TERMINAL_MARKER/);
  tick(10 * MINUTE);
  wc.simulateConnection(true);
  assert.ok(A("question").terminal, "exactly 10 minutes");
  tick(1);
  assert.equal(A("question").terminal, null, "10 minutes + 1 ms: gone");
});

test("ineligible terminal output is never attached: a success, another workspace, a run of another window", (t) => {
  for (const [label, prepare] of [
    ["a run that succeeded", ({ wc, ctx }) => wc.addTerminalRun({ commandLine: "node app.js", cwd: ctx.project, exitCode: 0, output: "OK_MARKER" })],
    ["another workspace", ({ wc, root }) => wc.addTerminalRun({ commandLine: "node x.js", cwd: path.join(root, "projects", "blog"), exitCode: 1, output: "OTHER_WS_MARKER" })],
  ]) {
    const u = unit(t);
    const ctx = u.everything();
    u.wc.legacy.terminalRuns = []; // only this case's run
    prepare({ wc: u.wc, ctx, root: u.root });
    assert.equal(u.A("question").terminal, null, label);
  }
  // Protocol 2: the active window A; window B's failed run, in B's own workspace, never goes with A's question.
  const u = unit(t);
  const sid = (n) => crypto.createHash("md5").update(`ctx-${n}`).digest("hex");
  const a = sid("A");
  const b = sid("B");
  u.wc.receiveFocus({ protocol: 2, session: a, seq: 1, focused: true });
  const bRun = u.wc.addTerminalRun({ protocol: 2, session: b, seq: 1, commandLine: "node b.js", cwd: path.join(u.root, "projects", "b"), exitCode: 1, output: "B_WINDOW_MARKER" }).run;
  assert.equal(u.A("question").terminal, null);
  const explain = u.A("terminal", { run: bRun });
  assert.equal(explain.terminal, null, "and the terminal task won't explain it either");
  assert.match(explain.excluded.find((e) => e.source === "terminal").reason, /isn't eligible/);
});

test("the error's file must be inside that run's workspace; an unrelated active file is never used instead", (t) => {
  const { A, everything, write } = unit(t);
  const ctx = everything();
  const inside = write("projects/shop/lib/util.js", "UTIL_MARKER;\n");
  const outside = write("projects/elsewhere/x.js", "ELSEWHERE_MARKER;\n");
  assert.equal(A("terminal", { run: ctx.run, errorFile: inside }).file.file, inside);
  const b = A("terminal", { run: ctx.run, errorFile: outside });
  assert.equal(b.file, null, "outside the run's workspace: no file at all (not the open app.js)");
  assert.ok(b.excluded.some((e) => /outside that run's workspace/.test(e.reason)));
});

test("provenance: a selection a command names is used only if it's part of the shared file", (t) => {
  const { A, everything } = unit(t);
  const ctx = everything();
  const q = A("question", { selection: { startLine: 1, endLine: 1, text: "FOREIGN_SELECTION_MARKER" } });
  assert.doesNotMatch(allText(q), /FOREIGN_SELECTION_MARKER/);
  assert.ok(q.excluded.some((e) => e.source === "selection"));
  const e = A("explain", { file: ctx.editorFile, selection: { startLine: 1, endLine: 1, text: "FOREIGN_SELECTION_MARKER" } });
  assert.equal(e.file, null, "explain: the code is explained alone, never paired with a file it isn't from");
  assert.match(e.selection.text, /FOREIGN_SELECTION_MARKER/, "(the selected code IS the request)");
  assert.ok(e.excluded.some((x) => x.source === "file" && /isn't part of that file/.test(x.reason)), "and it says why the file isn't named");
});

test("files are only read from disk inside CODE_HERO, never a secret file, and a too-big editor file is name only", (t) => {
  const { wc, A, root, write } = unit(t);
  const envFile = write("projects/shop/.env", "SECRET_FILE_MARKER=1\n");
  const outside = path.join(os.tmpdir(), "kiritan-not-code-hero.js");
  for (const [label, file, reason] of [["a secret file", envFile, /secrets/], ["outside CODE_HERO", outside, /outside CODE_HERO/], ["CODE_HERO itself", root, /outside CODE_HERO/]]) {
    const r = wc.resolveFile(file, { read });
    assert.equal(r.content, null, label);
    assert.match(r.reason, reason, label);
  }
  const big = write("projects/shop/big.js", "x;\n");
  wc.receiveContext({ file: big, content: "x".repeat(70 * 1024) }); // over maxFileKB (60): name only
  const b = A("question");
  assert.equal(b.file.file, big);
  assert.equal(b.file.content, null);
  assert.equal(b.code, null, "no content: nothing in the prompt, and no disk read instead");
});

// ======================= 12–13. Budgets and truncation =======================

test("budgets: the attached sources never exceed the request's room, the same inputs give the same result, and more room never shows less", (t) => {
  const { A, everything, write, wc } = unit(t);
  const ctx = everything();
  const big = write("projects/shop/big.js", Array.from({ length: 900 }, (_, i) => `const v${i} = ${i}; // ${"pad ".repeat(10)}`).join("\n"));
  wc.receiveContext({ file: big, content: read(big), workspaceFolders: [ctx.project], selection: { startLine: 400, endLine: 410, text: "const v400" } });
  for (const [contextTokens, answerTokens] of [[4096, 500], [4096, 2000], [8192, 1600], [1500, 500]]) {
    const b = A("question", { contextTokens, answerTokens, reserveText: "r".repeat(1200) });
    const prompt = Math.floor((contextTokens - answerTokens) * BUDGET_SAFETY);
    const attached = estimateTokens("r".repeat(1200)) + estimateTokens(b.code?.text ?? "") + estimateTokens(b.selection?.text ?? "") + estimateTokens(b.terminal ? `${b.terminal.run.commandLine}\n${b.terminal.output}` : "") + b.room.evidence / CHARS_PER_TOKEN;
    assert.ok(attached <= prompt + 2, `${contextTokens}/${answerTokens}: about ${Math.ceil(attached)} tokens for a ${prompt}-token prompt`);
    assert.deepEqual(A("question", { contextTokens, answerTokens, reserveText: "r".repeat(1200) }), b, "deterministic");
  }
  const small = A("question", { contextTokens: 2048 });
  const large = A("question", { contextTokens: 8192 });
  assert.ok(large.code.includedChars >= small.code.includedChars);
  assert.ok(large.code.firstLine <= 400 && large.code.lastLine >= 410, "the window is around the selection");
});

test("truncation metadata says exactly what was cut: original and included sizes match the real text", (t) => {
  const code = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join("\n");
  const w = windowCode(code, { start: 25, end: 25, maxLines: 9 });
  assert.equal(w.includedChars, w.text.length);
  assert.equal(w.originalChars, code.length);
  assert.deepEqual([w.firstLine, w.lastLine, w.totalLines, w.truncated], [21, 29, 50, true]);
  assert.match(w.text, /^ {4}… lines 1–20 not shown …\n 21\| line 21/);
  assert.match(w.text, / 29\| line 29\n {4}… lines 30–50 not shown …$/);
  const longLine = windowCode(`${"z".repeat(1000)}\nshort`, {});
  assert.equal(longLine.cutLines, 1);
  assert.match(longLine.text, /…\(line cut\)/);
  const c = clipText("a".repeat(500), 200, { keep: "end" });
  assert.equal(c.includedChars, c.text.length);
  assert.ok(c.includedChars <= 200);
  assert.match(c.text, new RegExp(`^…\\(${500 - (200 - 50)} characters not shown\\)…\\n`), "the exact number removed");
  assert.equal(c.text.endsWith("a".repeat(150)), true);

  const { A, everything, write, wc } = unit(t);
  const ctx = everything();
  const huge = write("projects/shop/huge.js", Array.from({ length: 2000 }, (_, i) => `const huge${i} = ${i};`).join("\n"));
  wc.receiveContext({ file: huge, content: read(huge), workspaceFolders: [ctx.project], selection: { startLine: 1, endLine: 2000, text: "s".repeat(9000) } });
  wc.addTerminalRun({ commandLine: "node huge.js", cwd: ctx.project, exitCode: 1, output: `E${"e".repeat(7000)}END_OF_OUTPUT` });
  const b = A("question");
  const cuts = Object.fromEntries(b.truncated.map((x) => [x.source, x]));
  assert.equal(cuts.file.includedChars, b.code.text.length);
  assert.equal(cuts.selection.includedChars, b.selection.text.length);
  assert.equal(cuts.selection.originalChars, 8000, "(the editor already keeps at most 8,000 characters of a selection when it arrives)");
  assert.equal(cuts.terminal.includedChars, b.terminal.output.length);
  assert.match(b.terminal.output, /END_OF_OUTPUT$/, "the end of the output is kept");
});

test("Code with me gets the WHOLE file or nothing (a part of it would be dangerous to rewrite)", (t) => {
  const { A, everything, write, wc } = unit(t);
  const ctx = everything();
  const fits = A("code", { file: ctx.editorFile, contextTokens: 8192, answerTokens: 1500 });
  assert.equal(fits.code.text, read(ctx.editorFile));
  assert.equal(fits.code.truncated, false);
  const big = write("projects/shop/huge.js", "const x = 1;\n".repeat(2500)); // ~32 KB
  wc.receiveContext({ file: big, content: read(big), workspaceFolders: [ctx.project] });
  const tooBig = A("code", { file: big, contextTokens: 8192, answerTokens: 4000 });
  assert.equal(tooBig.code, null);
  assert.match(tooBig.excluded.find((e) => e.source === "file").reason, /too big for the local model to rewrite/);
});

// ======================= 8–11. The lesson-check cache =======================

test("the cache key changes with the content and with the check settings, and only then", (t) => {
  const { wc, root } = unit(t);
  const file = path.join(root, "lessons", "a.js");
  const settings = { runLessonFiles: true, timeoutSeconds: 5, nodePath: "node", sandbox: "ok", tier: "T1" };
  const k = wc.checkKey(file, "same", settings);
  assert.equal(wc.checkKey(file, "same", { ...settings }), k, "the same content and settings: the same key");
  assert.equal(wc.checkKey(file.toUpperCase(), "same", settings), k, "(Windows paths ignore case)");
  assert.notEqual(wc.checkKey(file, "same!", settings), k, "content changed");
  for (const [name, value] of [["runLessonFiles", false], ["timeoutSeconds", 10], ["nodePath", "C:\\node.exe"], ["sandbox", "failed"], ["tier", "T1+T2"]]) {
    assert.notEqual(wc.checkKey(file, "same", { ...settings, [name]: value }), k, `${name} changed`);
  }
  assert.notEqual(wc.checkKey(path.join(root, "lessons", "b.js"), "same", settings), k, "another file");
});

test("the cache keeps at most 20 entries (the oldest go first; a hit becomes the newest), never stores a cached result, and stays in memory", (t) => {
  const { wc, tick } = unit(t);
  const ev = (i) => ({ checked: true, syntax: { ok: true }, run: { ok: true, output: `run ${i}` } });
  for (let i = 0; i < 25; i++) { tick(1); wc.rememberCheck(`k${i}`, ev(i)); }
  assert.equal(wc.checkCache.size, MAX_CHECK_CACHE);
  assert.equal(wc.cachedCheck("k0"), null, "the oldest were dropped");
  assert.equal(wc.cachedCheck("k5").evidence.run.output, "run 5");
  for (let i = 25; i < 44; i++) wc.rememberCheck(`k${i}`, ev(i)); // 19 more: k5 (refreshed) survives, k6 doesn't
  assert.ok(wc.cachedCheck("k5"));
  assert.equal(wc.cachedCheck("k6"), null);
  wc.rememberCheck("cached-one", { ...ev(99), cached: { at: T0 } });
  assert.equal(wc.cachedCheck("cached-one"), null, "a result that was itself cached is never stored again");
  const hit = wc.cachedCheck("k43");
  hit.evidence.run.output = "changed by a caller";
  assert.equal(wc.cachedCheck("k43").evidence.run.output, "run 43", "callers get a copy they can't corrupt the cache with... (stored as a copy)");
});

test("a cached result is labeled with its time and 'content unchanged', is never 'proven', and is never described as run now", () => {
  const evidence = { checked: true, file: "a.js", syntax: { ok: true }, run: { ok: true, exitCode: 0, output: "hi", sandboxed: true }, cached: { at: new Date(2026, 10, 30, 14, 2).getTime() } };
  assert.match(summarizeEvidence(evidence).headline, /^Ran with no errors · reported by the sandboxed run · cached from 14:02 \(content unchanged since\)$/);
  assert.equal(summarizeEvidence(evidence).cached, true);
  assert.match(describeEvidence(evidence, "a.js"), /^Cached check from 14:02: this exact content was checked then and hasn't changed since\. It was NOT run again now\./);
  assert.equal(provedWorking(evidence), false, "C3: never proof");
  assert.equal(provedWorking({ ...evidence, cached: null }), true, "(control: the same result, fresh, is)");
});

// ======================= Integration: the runners =======================

let fake;
test.before(async () => { fake = await startFakeOllama(); });
test.after(async () => { await fake.close(); });

async function app(t, overrides = {}) {
  const runs = [];
  const countingVerify = (file, options) => { runs.push(file); return verifyFile(file, options); };
  const ctx = await makeMentor(t, fake, overrides, { verifyFile: countingVerify });
  await ctx.mentor.sandboxChecking; // the sandbox's state is part of the cache key: let it settle
  const prompts = () => fake.requests.filter((r) => r.path === "/api/chat").map((r) => lastUserMessage(r.body));
  const askAndWait = async (question, extra = {}) => {
    const before = ctx.done().length;
    ctx.mentor.enqueue({ type: "ask", question, ...extra });
    await waitFor(() => ctx.done().length === before + 1, 15000, "the answer");
    return ctx.done().at(-1);
  };
  return { ...ctx, runs, prompts, lastPrompt: () => prompts().at(-1), askAndWait };
}

test("integration: Review, Debug and Debug's re-check always run a FRESH check, even when the typed-question cache holds this exact content (CB2)", async (t) => {
  const { mentor, write, runs, askAndWait, done } = await app(t);
  const file = write("lessons/a/app.js", 'print("crash");\n');
  mentor.setEditorContext({ file, content: 'print("crash");\n' });
  runs.length = 0;
  await askAndWait("why?");
  await askAndWait("why?");
  assert.equal(runs.length, 1, "(the second question used the cache)");
  mentor.reviewFile(file);
  await waitFor(() => done().length === 3, 15000, "review");
  assert.equal(runs.length, 2, "Review ran it again");
  const teacher = new Teacher(mentor);
  await teacher.startDebug();
  assert.equal(teacher.state.mode, "debug");
  assert.equal(runs.length, 3, "Debug ran it again");
  teacher.debugRecheck();
  await waitFor(() => runs.length === 4, 15000, "the re-check");
  assert.equal(runs.length, 4, "the re-check ran it again");
});

test("integration: only the typed question's path reads the cache (Run tests, Review, Debug, Code with me never do)", () => {
  const sources = Object.fromEntries(["core.js", "teaching.js", "cowork.js", "planner.js", "gitcoach.js"].map((f) => [f, fs.readFileSync(path.join(import.meta.dirname, "..", f), "utf8")]));
  const uses = (pattern) => Object.entries(sources).flatMap(([f, src]) => (src.match(new RegExp(pattern, "g")) ?? []).map(() => f));
  assert.deepEqual(uses("cachedCheck\\("), ["core.js"], "one place reads the cache...");
  assert.match(sources["core.js"], /async checkForQuestion\(bundle, signal\) \{[\s\S]*?this\.workContext\.cachedCheck\(bundle\.checkKey\)/, "...checkForQuestion");
  assert.deepEqual(uses("checkForQuestion\\(bundle, signal\\)"), ["core.js", "core.js"], "defined once, called once (by runQuestion)");
});

test("integration: changing a check setting makes the next typed question run the check again", async (t) => {
  const { mentor, write, runs, askAndWait } = await app(t);
  const file = write("lessons/a/app.js", 'console.log("same");\n');
  mentor.setEditorContext({ file, content: 'console.log("same");\n' });
  runs.length = 0;
  await askAndWait("what?");
  await askAndWait("what?");
  assert.equal(runs.length, 1);
  mentor.config.verify.timeoutSeconds += 1;
  await askAndWait("what?");
  assert.equal(runs.length, 2, "a new setting is a new key");
});

test("integration: a cached check never lets the AI claim the code works or is fixed (CB3)", async (t) => {
  const { mentor, write, askAndWait } = await app(t);
  const file = write("lessons/a/app.js", 'console.log("same");\n');
  mentor.setEditorContext({ file, content: 'console.log("same");\n' });
  fake.respond = () => "You fixed it! It works now.\nSAY: You fixed it.";
  const fresh = await askAndWait("did I fix it?");
  const cached = await askAndWait("did I fix it?");
  fake.respond = () => "GOOD: Clear names.\nFIX: Nothing major\nHINT: Keep going.\nTEST IT: Try an empty name.\nSAY: Nice and clear.";
  assert.match(fresh.answer, /fixed/i, "(control: a fresh, passing run may say so)");
  assert.doesNotMatch(cached.answer, /You fixed it/, "the cached one may not");
  assert.ok(cached.notes.some((n) => /Removed a claim that it's fixed/.test(n)));
});

test("integration: excluded or invalid sources never come back through a runner's own fallback", async (t) => {
  const { mentor, write, root, lastPrompt, askAndWait, done, prompts } = await app(t);
  mentor.state.autoReview = false;
  const project = path.join(root, "projects", "shop");
  const file = write("projects/shop/app.js", "// FILE_MARKER\nconst x = 1;\n");
  const saved = write("lessons/01/saved.js", "// SAVED_MARKER\n");
  mentor.state.lastFile = saved;
  mentor.setEditorContext({ file, content: read(file), workspaceFolders: [project], selection: { startLine: 2, endLine: 2, text: "const x = 1;" } });
  mentor.handleTerminalRun({ commandLine: "node app.js", cwd: project, exitCode: 1, output: "TERMINAL_MARKER" });
  await askAndWait("q", { exclude: ["file"] });
  assert.doesNotMatch(lastPrompt(), /FILE_MARKER|SAVED_MARKER/, "file excluded: neither the editor's nor the D1 file appears");
  assert.ok(mentor.lastContext.excluded.some((e) => e.source === "file"));
  await askAndWait("q", { exclude: ["terminal"] });
  assert.doesNotMatch(lastPrompt(), /TERMINAL_MARKER/);
  assert.match(lastPrompt(), /FILE_MARKER/, "(control: the file is back when it isn't excluded)");
  await askAndWait("q", { selection: { startLine: 1, endLine: 1, text: "FOREIGN_SELECTION_MARKER" } });
  assert.doesNotMatch(lastPrompt(), /FOREIGN_SELECTION_MARKER/, "a selection that isn't in the shared file");
  // A terminal job for a run Kiritan never received: nothing is sent at all.
  const chats = prompts().length;
  const before = done().length;
  await mentor.enqueue({ type: "terminal", run: { commandLine: "node forged.js", cwd: project, exitCode: 1, output: "FORGED_RUN_MARKER" }, errorText: "x" });
  assert.equal(prompts().length, chats, "no AI request for an ineligible run");
  assert.equal(done().length, before);
});

test("integration: the planner sends ONLY the goal, even with a live file, a selection, a failed run and a saved file around", async (t) => {
  const { mentor, write, root, lastPrompt, events } = await app(t);
  mentor.state.autoReview = false;
  const project = path.join(root, "projects", "shop");
  const file = write("projects/shop/app.js", "// EDITOR_MARKER\n");
  mentor.state.lastFile = write("lessons/01/saved.js", "// SAVED_MARKER\n");
  mentor.setEditorContext({ file, content: read(file), workspaceFolders: [project], selection: { startLine: 1, endLine: 1, text: "// EDITOR_MARKER" } });
  mentor.handleTerminalRun({ commandLine: "node app.js", cwd: project, exitCode: 1, output: "TERMINAL_MARKER" });
  new Planner(mentor).plan("a shopping API with products and orders");
  await waitFor(() => events.some((e) => e.type === "project-plan"), 15000, "the plan");
  assert.doesNotMatch(lastPrompt(), /EDITOR_MARKER|SAVED_MARKER|TERMINAL_MARKER|app\.js|projects/, "nothing but the goal");
  assert.match(lastPrompt(), /a shopping API with products and orders/);
});

test("integration: Code with me sends the target file, its own VS Code problems and test names, never the terminal or other files", async (t) => {
  const { mentor, write, root, lastPrompt, events } = await app(t, { watchFolders: ["lessons", "projects"] });
  new CoWorker(mentor); // registers itself as mentor.coworker (as the app does)
  mentor.state.autoReview = false;
  const project = path.join(root, "projects", "calc");
  const file = write("projects/calc/math.js", "function add(a, b) {\n  return a - b; // TARGET_MARKER\n}\n");
  write("projects/calc/secret-plans.js", "// NEIGHBOUR_MARKER\n");
  write("projects/calc/math.test.js", "// test file\n");
  mentor.setEditorContext({ file, content: read(file), workspaceFolders: [project], diagnostics: [{ line: 2, severity: "warning", message: "PROBLEM_MARKER" }] });
  mentor.handleTerminalRun({ commandLine: "node math.js", cwd: project, exitCode: 1, output: "TERMINAL_MARKER" });
  fake.respond = () => "PLAN: fix it\nFILE: projects/calc/math.js\n```js\nfunction add(a, b) {\n  return a + b;\n}\n```\nSAY: Fixed the sign.";
  mentor.coworker.request({ kind: "fix", file });
  await waitFor(() => events.some((e) => e.type === "proposal"), 15000, "the proposal");
  fake.respond = () => "GOOD: Clear names.\nFIX: Nothing major\nHINT: Keep going.\nTEST IT: Try an empty name.\nSAY: Nice and clear.";
  const prompt = lastPrompt();
  assert.match(prompt, /TARGET_MARKER/);
  assert.match(prompt, /PROBLEM_MARKER/);
  assert.match(prompt, /math\.test\.js/, "its own test file's name");
  assert.doesNotMatch(prompt, /TERMINAL_MARKER|NEIGHBOUR_MARKER|secret-plans/, "no terminal, no other files of the folder");
});
