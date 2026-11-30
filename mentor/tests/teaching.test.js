// The Teacher (Phase 3): Teach, Pair and Debug modes plus the hint ladder, with a fake AI.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { Teacher } from "../teaching.js";
import { startFakeOllama, lastUserMessage } from "./helpers/fake-ollama.js";
import { makeMentor, waitFor } from "./helpers/mentor-setup.js";
import { HELLO_WITH_PRINT } from "./helpers/incident.js";

const LESSONS = path.resolve(import.meta.dirname, "..", "..", "lessons");
const SOLUTION = fs.readFileSync(path.join(import.meta.dirname, "fixtures", "solutions", "scores.js"), "utf8");

let fake;
test.before(async () => { fake = await startFakeOllama(); });
test.after(async () => { await fake.close(); });

async function setup(t) {
  const ctx = await makeMentor(t, fake);
  // A real exercise inside the temporary CODE_HERO folder: the kit plus Lesson 02.
  fs.cpSync(path.join(LESSONS, "_kit"), path.join(ctx.root, "lessons", "_kit"), { recursive: true });
  fs.cpSync(path.join(LESSONS, "phase-1-javascript", "02-scores"), path.join(ctx.root, "lessons", "phase-1-javascript", "02-scores"), { recursive: true });
  const teacher = new Teacher(ctx.mentor);
  const idle = () => waitFor(() => !ctx.mentor.current && ctx.mentor.queue.length === 0, 15000, "Kiritan to finish");
  const chats = () => fake.requests.filter((r) => r.path === "/api/chat");
  const scores = path.join(ctx.root, "lessons", "phase-1-javascript", "02-scores", "scores.js");
  return { ...ctx, teacher, idle, chats, scores };
}

test("Teach mode: all 8 steps; only step 5 uses the AI; the quiz is graded by code and recorded", async (t) => {
  const { teacher, mentor, write, idle, chats } = await setup(t);
  const file = write("lessons/a/greet.js", 'function greet(name) {\n  return "Hi " + name;\n}\nconsole.log(greet("Ana"));\n');
  mentor.state.lastFile = file;
  const before = chats().length;

  assert.equal(teacher.startTeach("parameters-return"), true);
  let view = teacher.snapshot().teach;
  assert.equal(view.step, 1);
  assert.match(view.text, /you already use it on line 1, 2/);
  teacher.teachNext();
  assert.match(teacher.snapshot().teach.text, /Parameters are a function's inputs/);
  teacher.teachNext();
  teacher.teachNext();
  assert.equal(teacher.snapshot().teach.output, "8\n21");
  assert.equal(chats().length, before, "steps 1-4 use no AI");

  fake.respond = (body) => {
    assert.match(lastUserMessage(body), /I'm learning this concept: Parameters and return values/);
    assert.match(lastUserMessage(body), /line\(s\) 1, 2/);
    return "Line 2 returns the greeting.\nSAY: Your greet returns a value on line 2.";
  };
  teacher.teachNext(); // step 5
  await idle();
  view = teacher.snapshot().teach;
  assert.equal(view.connect.status, "done");
  assert.equal(view.text, "Line 2 returns the greeting.");

  teacher.teachNext(); // 6
  teacher.teachNext(); // 7
  fake.respond = (body) => {
    assert.match(lastUserMessage(body), /I'm practicing Parameters and return values/);
    return "GOOD: Returns.\nFIX: Nothing major\nHINT: ok\nTEST IT: empty name\nSAY: Good.";
  };
  teacher.teachReviewAttempt();
  await idle();
  assert.equal(teacher.state.teach.reviewed, true);

  teacher.teachNext(); // 8
  const quiz = teacher.snapshot().teach.quiz;
  assert.equal(quiz.id, "parameters-return-1");
  teacher.answerQuiz(0); // wrong
  const graded = teacher.snapshot().teach.quiz;
  assert.equal(graded.correct, false);
  assert.equal(graded.answer, 1);
  assert.match(graded.explain, /missing-return bug/);
  const quizEvent = mentor.readActivity().find((e) => e.kind === "quiz");
  assert.deepEqual([quizEvent.conceptId, quizEvent.correct], ["parameters-return", false]);

  teacher.anotherQuestion();
  assert.equal(teacher.snapshot().teach.quiz.id, "parameters-return-2", "a new question, not the same one");
  teacher.finishTeach();
  assert.equal(teacher.snapshot().mode, "review");
});

test("hint ladder on an exercise: hand-written hints, NO AI call, and the solution waits for an attempt", async (t) => {
  const { teacher, mentor, idle, chats, scores } = await setup(t);
  mentor.state.lastFile = scores; // D1 (M2 Step 1): saved this session, so its tests are the ones to run
  await mentor.runTests();
  await idle();
  let problem = teacher.snapshot().problem;
  assert.equal(problem.kind, "exercise");
  assert.equal(problem.title, "total(scores): add up all the scores");

  const before = chats().length;
  for (let level = 1; level <= 4; level++) teacher.moreHelp();
  problem = teacher.snapshot().problem;
  assert.deepEqual(problem.hints.map((h) => h.level), [1, 2, 3, 4]);
  assert.match(problem.hints[0].text, /what number would you start with/);
  assert.match(problem.hints[3].text, /let sum = ___/);
  assert.equal(chats().length, before, "hand-written hints never call the AI");

  teacher.showSolution();
  assert.equal(teacher.snapshot().problem.needsConfirm, true, "no attempt yet: ask first");
  assert.equal(teacher.snapshot().problem.hints.length, 4);
  teacher.cancelSolution();

  // An attempt: a changed save of the exercise file.
  fs.writeFileSync(scores, fs.readFileSync(scores, "utf8").replace("// your code here", "let sum = 0;"));
  mentor.onFileSaved(scores);
  assert.equal(teacher.snapshot().problem.attempts, 1);
  teacher.showSolution();
  const solution = teacher.snapshot().problem.hints.at(-1);
  assert.equal(solution.level, 5);
  assert.match(solution.text, /let sum = 0;\n {2}for \(const score of scores\)/);
  const hintEvents = mentor.readActivity().filter((e) => e.kind === "hint");
  assert.deepEqual(hintEvents.map((e) => e.level), [1, 2, 3, 4, 5]);
  assert.equal(hintEvents.at(-1).withoutAttempt, false);
});

test("hint ladder on a review problem: AI hints are cut down to their level, whatever the AI writes", async (t) => {
  const { teacher, mentor, write, idle } = await setup(t);
  const file = write("lessons/b/greet.js", 'function greet(name) {\n  console.log("Hi " + name);\n}\nconst x = greet("Ana");\n');
  fake.respond = () => "GOOD: ok\nFIX: Line 2: it prints instead of returning.\nHINT: return it\nTEST IT: x\nSAY: Return the text.";
  await mentor.reviewFile(file);
  await idle();
  assert.equal(teacher.snapshot().problem.kind, "review");

  // The AI ignores the rules and leaks the full solution at every level.
  fake.respond = () => "Try this:\n```js\nfunction greet(name) {\n  return `Hi ${name}`;\n}\n```\n```text\n1. Build the text.\n2. Give it back.\n```\nSAY: Here.";
  teacher.moreHelp();
  await idle();
  let hint = teacher.snapshot().problem.hints.at(-1);
  assert.equal(hint.level, 1);
  assert.doesNotMatch(hint.text, /return `Hi/);
  assert.doesNotMatch(hint.text, /Build the text/, "level 1 removes even pseudocode blocks");
  assert.match(hint.notes.join(" "), /Hint level 1: removed 2 part/);

  teacher.moreHelp();
  await idle();
  teacher.moreHelp();
  await idle();
  hint = teacher.snapshot().problem.hints.at(-1);
  assert.equal(hint.level, 3);
  assert.match(hint.text, /Build the text/, "pseudocode survives at level 3");
  assert.doesNotMatch(hint.text, /return `Hi/);

  teacher.showSolution();
  assert.equal(teacher.snapshot().problem.needsConfirm, true);
  teacher.showSolution({ confirmed: true });
  await idle();
  hint = teacher.snapshot().problem.hints.at(-1);
  assert.equal(hint.level, 5);
  assert.match(hint.text, /return `Hi \$\{name\}`/);
  assert.equal(hint.check, "✓ Kiritan's code ran with no errors (reported by the sandboxed run)", "even the solution is checked (in the sandbox) before you see it");
  assert.equal(mentor.readActivity().filter((e) => e.kind === "hint").at(-1).withoutAttempt, true);
});

test("Pair mode on an exercise: steps come from the lesson and the tests decide, with no AI", async (t) => {
  const { teacher, mentor, idle, chats, scores } = await setup(t);
  mentor.state.lastFile = scores;
  teacher.startPair("", { file: scores });
  let pair = teacher.snapshot().pair;
  assert.deepEqual(pair.steps.map((s) => s.id), ["task1", "task2", "task3", "task4"]);
  assert.equal(pair.steps[0].status, "doing");

  fs.writeFileSync(scores, SOLUTION);
  const before = chats().length;
  teacher.pairCheck();
  await idle();
  pair = teacher.snapshot().pair;
  assert.equal(pair.feedback.verdict, "yes");
  assert.equal(pair.feedback.proven, true);
  assert.equal(chats().length, before, "passing tests need no AI");

  teacher.pairNext();
  assert.equal(teacher.snapshot().pair.current, 1);
  assert.equal(teacher.snapshot().pair.steps[0].status, "done");
});

test("Pair mode on your own goal: the AI plans, checks ONE step at a time, and YOU decide Next", async (t) => {
  const { teacher, write, idle } = await setup(t);
  const file = write("projects/biggest/biggest.js", "function biggest(list) {\n}\n");
  fake.respond = () => "GOAL: Find the biggest number in a list.\nPLAN:\n1. Handle an empty list.\n2. Loop over the numbers.\n3. Return the biggest.\nCONCEPTS: loops\nSTEP 1: Check the length.\nTEST IT: [3, 9, 2]\nSAY: Let's go.";
  teacher.startPair("a function that finds the biggest number", { file });
  await idle();
  let pair = teacher.snapshot().pair;
  assert.deepEqual(pair.steps.map((s) => s.text), ["Handle an empty list.", "Loop over the numbers.", "Return the biggest."]);

  fake.respond = (body) => {
    assert.match(lastUserMessage(body), /Current step \(1 of 3\): Handle an empty list\./);
    return "STEP DONE: partly\nGOOD: started\nMISSING: the check\nNEXT: compare the length\nSAY: Almost.";
  };
  teacher.pairCheck();
  await idle();
  pair = teacher.snapshot().pair;
  assert.equal(pair.feedback.verdict, "partly");
  assert.equal(pair.current, 0, "the AI's opinion never moves you on by itself");

  teacher.pairNext();
  teacher.pairNext();
  teacher.pairNext();
  assert.equal(teacher.snapshot().pair.finished, true);
  fake.respond = (body) => {
    assert.match(lastUserMessage(body), /Here is how I would test it:[\s\S]*empty list/);
    return "Good start. Add negative numbers.\nSAY: Add negatives.";
  };
  teacher.pairSubmitTestPlan("Try [3, 9, 2] and an empty list.");
  await idle();
  assert.match(teacher.snapshot().pair.testFeedback.text, /Add negative numbers/);
});

test("Debug mode: read the error (graded by code), understand it, and 'fixed' only after a real rerun", async (t) => {
  const { teacher, mentor, write, idle, chats } = await setup(t);
  const file = write("lessons/01-hello/hello.js", HELLO_WITH_PRINT);
  mentor.state.lastFile = file;
  await teacher.startDebug();
  await idle();
  let debug = teacher.snapshot().debug;
  assert.deepEqual([debug.error.type, debug.error.message, debug.error.line], ["ReferenceError", "print is not defined", 6]);
  assert.equal(debug.lineText, "print(a);");
  assert.deepEqual(debug.typeChoices, ["ReferenceError", "SyntaxError", "TypeError"]);
  assert.equal(debug.canNext, false);

  teacher.debugAnswer("type", "TypeError");
  assert.equal(teacher.snapshot().debug.answers.type.correct, false);
  teacher.debugAnswer("type", "ReferenceError");
  teacher.debugAnswer("line", "6");
  debug = teacher.snapshot().debug;
  assert.equal(debug.answers.line.correct, true);
  assert.equal(debug.canNext, true);

  teacher.debugNext(); // 2: what it means
  debug = teacher.snapshot().debug;
  assert.match(debug.pattern, /looked for this name everywhere/);
  assert.match(debug.codeNote, /`print\(\)` isn't defined anywhere/, "the code reader agrees, without AI");

  teacher.debugNext(); // 3: find the cause
  const before = chats().length;
  teacher.moreHelp();
  teacher.moreHelp();
  const hints = teacher.snapshot().problem.hints;
  assert.match(hints[0].text, /Line 6 \(print\(a\);\) uses `print`\. Where in your file is `print` created\?/);
  assert.match(hints[1].text, /print\(\) is Python, not JavaScript/);
  assert.equal(chats().length, before, "the first two debug hints are hand-written");

  teacher.debugNext(); // 4: fix it
  teacher.debugNext();
  assert.equal(teacher.snapshot().debug.step, 4, "can't move on before a real rerun");
  fs.writeFileSync(file, HELLO_WITH_PRINT.replace(/print\(/g, "console.log("));
  mentor.onFileSaved(file); // saving re-runs automatically
  await idle();
  debug = teacher.snapshot().debug;
  assert.equal(debug.verified, true);
  assert.equal(debug.step, 5);
  assert.match(debug.note, /runs with no errors now/);
  assert.equal(teacher.snapshot().problem, null);

  teacher.debugReflect("Read the error type and line first.");
  assert.equal(teacher.snapshot().mode, "review");
  assert.ok(mentor.readActivity().some((e) => e.kind === "debug" && e.verified === true));
});

test("'teach me loops' and 'Teach me this code' start Teach mode with the right concept", async (t) => {
  const { teacher } = await setup(t);
  assert.equal(teacher.routeQuestion("teach me loops"), true);
  assert.equal(teacher.snapshot().teach.conceptId, "loops");
  assert.equal(teacher.routeQuestion("why is my code slow?"), false, "normal questions aren't hijacked");
  assert.equal(teacher.teachFromCode("function greet(name = 'x') { return `Hi ${name}`; }"), true);
  assert.equal(teacher.snapshot().teach.conceptId, "default-parameters", "the most specific concept");
});

test("VS Code's 'Teach me this code' and 'Start a guided session' commands reach the Teacher", async (t) => {
  const { teacher, mentor, scores } = await setup(t);
  const teach = mentor.handleEditorCommand({ command: "teach", file: scores, code: "for (const s of scores) { sum = sum + s; }" });
  assert.equal(teach.ok, true);
  assert.equal(teacher.snapshot().teach.conceptId, "loops");
  const pair = mentor.handleEditorCommand({ command: "guided-session", goal: "finish the scores lesson", file: scores });
  assert.equal(pair.ok, true);
  assert.equal(teacher.snapshot().mode, "pair");
  assert.equal(teacher.snapshot().pair.steps.length, 4, "an exercise file pairs on the lesson's own steps");
  assert.equal(mentor.handleEditorCommand({ command: "teach", code: "// just a comment" }).ok, false);
});

test("your place is saved: a restart brings back the same lesson step", async (t) => {
  const { teacher, mentor } = await setup(t);
  teacher.startTeach("arrays");
  teacher.teachNext();
  teacher.teachNext();
  const reloaded = new Teacher(mentor);
  assert.equal(reloaded.snapshot().mode, "teach");
  assert.equal(reloaded.snapshot().teach.step, 3);
  assert.equal(reloaded.snapshot().teach.conceptId, "arrays");
});

test("tests decide proof: 'it works' is only allowed when the exercise tests pass", async (t) => {
  const { mentor, idle, scores, done } = await setup(t);
  const claim = "GOOD: Nice.\nFIX: Nothing major\nHINT: ok\nTEST IT: x\nSAY: It works now!";
  fake.respond = () => claim;
  // Runs without crashing, but the logic is wrong: crash-free is NOT proof any more.
  fs.writeFileSync(scores, "function total(s) { return 1; }\nfunction average(s) { return 1; }\nfunction highest(s) { return 1; }\n");
  await mentor.reviewFile(scores);
  await idle();
  assert.doesNotMatch(done().at(-1).summary, /works now/i);
  fs.writeFileSync(scores, SOLUTION);
  await mentor.reviewFile(scores);
  await idle();
  assert.equal(done().at(-1).summary, "It works now!", "every test passes, so the claim is proven");
});
