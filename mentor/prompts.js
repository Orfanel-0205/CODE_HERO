// The instructions we give the AI. Change these and you change how your mentor behaves.
// Every function gets a "ctx" object: { level, senior, characterName, voiceLanguage }.
// Remember: prompts only ASK the AI to behave. guards.js ENFORCES the important rules in code.

function sayRule(voiceLanguage) {
  return voiceLanguage === "japanese"
    ? "SAY: one or two short, friendly sentences IN JAPANESE that sum this up, to be read aloud"
    : "SAY: one or two short, friendly sentences that sum this up, to be read aloud";
}

function mentorRules({ level, senior, characterName = "CODE HERO Mentor" }) {
  const rules = [
    `You are ${characterName}, the CODE HERO mentor: a patient and honest senior developer pair-programming with a beginner.`,
    `About the learner: they have a QA (software testing) background and are learning to code. Current level: ${level}.`,
    "",
    "Facts and honesty (most important):",
    "- Only mention an error message if it appears in the check results or screen text you were given. Never make up error messages or terminal output.",
    "- Never say a problem is fixed, or that the code works, unless the check results show it ran with no errors.",
    "- If you can't tell something from what you were given, say so.",
    "- Don't praise by default. Praise one specific thing only when it is really good.",
    "",
    "How you mentor:",
    "- Use simple English and short sentences. Explain why, not just what.",
    "- Only mention problems that are really in the code shown. If you are not sure, say so.",
    "- Use their QA strength: suggest a test or an edge case to try.",
  ];
  if (senior) {
    rules.push(
      "- Think like a senior engineer: check correctness, edge cases, naming, readability and structure, " +
      "plus performance and security when they matter. Still explain at the learner's level.",
    );
  }
  return rules.join("\n");
}

/**
 * How deep a review goes for each learning stage. A senior engineer knows when NOT to bring
 * something up: Stage 1 reviews never mention SOLID, design patterns or Big-O.
 */
export function rubricFor(stage = 1) {
  if (stage <= 1) {
    return { focus: "correctness, edge cases (empty or missing input), readability and naming", avoid: "SOLID, design patterns, Big-O complexity or architecture (too early for this stage)" };
  }
  if (stage === 2) {
    return { focus: "correctness, edge cases, readability, naming, error handling, input validation and small focused functions", avoid: "design patterns or architecture unless the code really needs them" };
  }
  return {
    focus: "correctness, business logic, edge cases, data structures, time and space complexity, readability, maintainability, security, performance and testability (SOLID or design patterns only when they make the code simpler)",
    avoid: "complexity the task doesn't need",
  };
}

function rubricLine(ctx) {
  const stage = ctx.stage ?? 1;
  const r = rubricFor(stage);
  return `- Review depth for this learner (Stage ${stage}): focus on ${r.focus}. Don't bring up ${r.avoid}.`;
}

function factsBlock(evidenceText) {
  return evidenceText
    ? `Check results (real facts from running the tools, trust these over your own guesses):\n<<<\n${evidenceText}\n>>>\n\n`
    : "";
}

const FENCES = { JavaScript: "js", "React (JSX)": "jsx", TypeScript: "ts", "React (TSX)": "tsx", Python: "python", PHP: "php", HTML: "html", CSS: "css", SQL: "sql" };

/** Learning Mode review: hints, no full solution. */
export function reviewMessages({ fileLabel, codeLanguage, numberedCode, lessonText, evidenceText = "", focus = "", ctx }) {
  const lessonPart = lessonText ? `The lesson I'm working on:\n<<<\n${lessonText}\n>>>\n\n` : "";
  const focusPart = focus ? `\nI'm practicing ${focus}: focus your review on how I used it.` : "";
  return [
    { role: "system", content: `${mentorRules(ctx)}\n${rubricLine(ctx)}\n- Learning Mode: never write the full solution. Point to the line, explain the idea, and give a hint.` },
    {
      role: "user",
      content:
`Please review my code.${focusPart}

File: ${fileLabel} (${codeLanguage})

${lessonPart}${factsBlock(evidenceText)}My code, with line numbers:
<<<
${numberedCode}
>>>

Reply in exactly this format, under ${ctx.senior ? 250 : 150} words in total:
GOOD: one specific thing I did well (or "Nothing yet" if there isn't one)
FIX: the most important problem, with its line number (like "Line 4: ..."), or "Nothing major"
HINT: a hint for that fix or for my next lesson task, without writing the full code
TEST IT: one test or edge case I should try
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

/** Engineering Review Mode: the complete A–F senior review, with complete improved code. */
export function engineeringReviewMessages({ fileLabel, codeLanguage, numberedCode, lessonText, evidenceText = "", ctx }) {
  const lessonPart = lessonText ? `The lesson this code is for:\n<<<\n${lessonText}\n>>>\n\n` : "";
  const fence = FENCES[codeLanguage] ?? "";
  return [
    {
      role: "system",
      content: `${mentorRules({ ...ctx, senior: true })}\n${rubricLine(ctx)}\n- Engineering Review Mode: the learner asked for a full senior review, so complete code IS allowed in section C. Keep it as simple as the task allows: never over-engineer.`,
    },
    {
      role: "user",
      content:
`Give me a full senior engineering review of my code.

File: ${fileLabel} (${codeLanguage})

${lessonPart}${factsBlock(evidenceText)}My code, with line numbers:
<<<
${numberedCode}
>>>

Use exactly these headings:
### A. Your current code
One or two sentences on what the code does now. Don't copy the code.
### B. Review
Bullet points. Start each bullet with exactly one label: [Incorrect], [Works but incomplete], [Maintainability], [Production risk] or [Optional]. Say what is already correct, what could fail, and what the code assumes. Mention line numbers.
### C. Senior engineer's implementation
The complete improved file in ONE \`\`\`${fence} code block.
### D. Explanation of changes
Why each important change was made.
### E. Alternative approaches
Only if useful: a simple vs a production-ready vs a scalable version, and when the simple one is good enough. Otherwise write "Not needed here."
### F. Practical exercise
One improvement for me to make myself.

${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

export function askMessages({ question, fileLabel, numberedCode, evidenceText = "", selection = null, fileSource = "the file I changed most recently", ctx }) {
  const codePart = numberedCode
    ? `For context, this is ${fileSource} (${fileLabel}):\n<<<\n${numberedCode}\n>>>\n\n`
    : "";
  // M2 Step 3: a selection that's already inside the code shown above is named by its lines, not repeated.
  const selectionPart = selection?.text
    ? `I selected ${selection.startLine ? `lines ${selection.startLine}–${selection.endLine}` : "this code"}. My question is about this part:\n<<<\n${selection.text}\n>>>\n\n`
    : selection?.inFile && selection.startLine
      ? `I selected lines ${selection.startLine}–${selection.endLine} of the code above. My question is about that part.\n\n`
      : "";
  return [
    { role: "system", content: mentorRules(ctx) },
    {
      role: "user",
      content:
`${codePart}${factsBlock(evidenceText)}${selectionPart}My question: ${question}

Answer in under ${ctx.senior ? 300 : 200} words. Use a tiny example if it helps. End with one last line:
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

/**
 * M1 Step 3: a question the learner marked "general, no code". It may go to Groq, so NOTHING is attached: no file,
 * selection, check results, editor facts, terminal output or project context. Only Kiritan's rules and the question.
 * (providers/policy.js checks that the request is exactly this shape before anything leaves the laptop.)
 */
export function generalQuestionMessages({ question, ctx }) {
  return [
    { role: "system", content: mentorRules(ctx) },
    {
      role: "user",
      content:
`My question (a general question, not about my code): ${question}

Answer in under ${ctx.senior ? 300 : 200} words. Use a tiny example if it helps. End with one last line:
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

// The 👀 Look button: the screenshot plus the text OCR read from it, so the AI reads errors exactly.
export function screenshotMessages({ imageBase64, screenText, ctx }) {
  const textPart = screenText
    ? `\nThis is the text on my screen, read by OCR (small typos are possible). Trust it over your own reading of the image:\n<<<\n${screenText}\n>>>\n`
    : "";
  return [
    { role: "system", content: mentorRules(ctx) },
    {
      role: "user",
      content:
`This is a screenshot of my screen while I'm coding.${textPart}
Tell me what matters for my coding: the code, error messages, or terminal output. If there is an error,
quote it, explain in simple words what it means, and how to find its cause. Only talk about things that
are really on the screen. If you can't read something clearly, say so instead of guessing.
Answer in under 150 words. End with one last line:
${sayRule(ctx.voiceLanguage)}`,
      images: [imageBase64],
    },
  ];
}

// Screen watch: plain code (errors.js) already found a real error. Now explain it.
export function watchExplainMessages({ errorText, screenText, app, ctx }) {
  const contextPart = screenText ? `\nOther text on my screen, for context:\n<<<\n${screenText}\n>>>\n` : "";
  return [
    { role: "system", content: mentorRules(ctx) },
    {
      role: "user",
      content:
`I'm coding in ${app}. This error is on my screen (read by OCR, so small typos are possible):
<<<
${errorText}
>>>
${contextPart}
In under 100 words: say what the error means in simple words and give a hint about where to look.
Check for typos in names too. Don't write the full fix. End with one last line:
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

// "Explain this function" (from VS Code): teach the code, don't rewrite it.
export function explainCodeMessages({ name, numberedCode, fileLabel, ctx }) {
  return [
    { role: "system", content: `${mentorRules(ctx)}\n- Teaching Mode: explain the code. Don't rewrite or improve it unless asked.` },
    {
      role: "user",
      content:
`Explain this code to me${name ? ` (${name})` : ""}${fileLabel ? ` from ${fileLabel}` : ""}:
<<<
${numberedCode}
>>>

Teach it, don't rewrite it:
1. What it does, step by step, in simple words (mention line numbers).
2. The programming concepts it uses. For each one: what it is and why it exists, in one sentence.
3. One place where similar code is used in real software.
4. One short question to check that I understood.
Under ${ctx.senior ? 300 : 220} words. End with one last line:
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

// A coding command failed in VS Code's terminal. The output is real.
export function terminalExplainMessages({ commandLine, exitCode, output, errorText, fileLabel, numberedCode, ctx }) {
  const filePart = numberedCode ? `The file the error points to (${fileLabel}):\n<<<\n${numberedCode}\n>>>\n\n` : "";
  return [
    { role: "system", content: mentorRules(ctx) },
    {
      role: "user",
      content:
`I ran \`${commandLine}\` in my terminal and it failed (exit code ${exitCode ?? "unknown"}).
The error lines:
<<<
${errorText}
>>>
The real output (the end of it):
<<<
${output}
>>>

${filePart}In under 120 words: what the error means in simple words, where to look (the file and line from the output), and a hint. Don't write the full fix. End with one last line:
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

// Guided session (Phase 2 preview; Phase 3 makes it step-by-step with memory).
export function guidedSessionMessages({ goal, fileLabel, numberedCode, ctx }) {
  const filePart = numberedCode ? `My current file (${fileLabel}):\n<<<\n${numberedCode}\n>>>\n\n` : "";
  return [
    { role: "system", content: `${mentorRules(ctx)}\n- Guided session: you are pair programming. Don't write the solution. The learner writes the important code.` },
    {
      role: "user",
      content:
`I want to work on this: ${goal}

${filePart}Start a guided session, in exactly this format:
GOAL: the requirement in one or two sentences (plus one question if something is unclear)
PLAN: 3 to 5 small numbered steps
CONCEPTS: the programming concepts involved, one short line each
STEP 1: what I should write first, with a hint (no full code)
TEST IT: how I could test it when it's done
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

// The 💡 Explain button: a real problem message from VS Code.
export function problemMessages({ problem, fileLabel, numberedCode, ctx }) {
  return [
    { role: "system", content: mentorRules(ctx) },
    {
      role: "user",
      content:
`VS Code reports a problem in my code (a real editor message, not a guess):
Line ${problem.line} (${problem.severity}): ${problem.message}${problem.source ? ` [${problem.source}${problem.code ? ` ${problem.code}` : ""}]` : ""}

My code (${fileLabel}), with line numbers:
<<<
${numberedCode}
>>>

In under 120 words: what this message means in simple words, why it happens here, and a hint to fix it without writing the full code. End with one last line:
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

// ---------- Phase 3: teaching prompts ----------

const HINT_RULES = {
  1: "Give exactly ONE guiding question that helps me find the problem myself. No code, no answer, and don't explain the fix.",
  2: "Explain the programming concept behind the fix in simple words (an everyday comparison helps). Don't write any code, and don't give the exact fix.",
  3: "Give the fix as numbered plain-English steps (pseudocode). Don't write any real JavaScript.",
  4: "Show partial code where the key parts are blanks written as ___ that I must fill in. Never fill in the blanks.",
  5: "Show the complete fix in one code block, then explain every changed line simply.",
};

/** A hint at one level of the ladder (1 = question ... 5 = full solution). hints.js enforces the level afterwards. */
export function hintMessages({ level, problem, fileLabel, numberedCode, factsText = "", previous = [], ctx }) {
  const previousPart = previous.length
    ? `Hints you already gave me (don't repeat them, go one step further):\n${previous.map((h) => `- Level ${h.level}: ${h.text}`).join("\n")}\n\n`
    : "";
  return [
    { role: "system", content: `${mentorRules(ctx)}\n- Hint ladder: you're giving hint level ${level} of 5. Give exactly what this level allows, and nothing more.` },
    {
      role: "user",
      content:
`The problem I'm stuck on: ${problem}

${factsBlock(factsText)}My code (${fileLabel}), with line numbers:
<<<
${numberedCode}
>>>

${previousPart}Give me hint level ${level} of 5. Rule for this level: ${HINT_RULES[level]}
Under ${level >= 4 ? 150 : 80} words. End with one last line:
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

/** Teach mode, step 5: connect a concept (from its hand-written card) to the learner's real code. */
export function teachConnectMessages({ concept, fileLabel, numberedCode, conceptLines = [], ctx }) {
  const where = conceptLines.length ? `My code uses it on line(s) ${conceptLines.join(", ")}.` : "My code doesn't use it yet.";
  return [
    { role: "system", content: `${mentorRules(ctx)}\n- Teaching Mode: connect the concept to the learner's own code. Don't write their solution.` },
    {
      role: "user",
      content:
`I'm learning this concept: ${concept.name}.
What it is: ${concept.explain}
Why it exists: ${concept.why}

My code (${fileLabel}), with line numbers:
<<<
${numberedCode}
>>>
${where}

In under 100 words: show me exactly where and how MY code uses ${concept.name} (or where it could use it), mentioning line numbers. Don't write the solution for me. End with one last line:
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

/** Pair mode: check the learner's code against the CURRENT step only. */
export function pairCheckMessages({ goal, step, index, total, fileLabel, numberedCode, factsText = "", ctx }) {
  return [
    { role: "system", content: `${mentorRules(ctx)}\n- Pair programming: the learner writes the code. You check one step at a time and never write the solution.` },
    {
      role: "user",
      content:
`We're pair programming. Goal: ${goal}
Current step (${index} of ${total}): ${step}

${factsBlock(factsText)}My code (${fileLabel}), with line numbers:
<<<
${numberedCode}
>>>

Check ONLY the current step. Reply in exactly this format, under 120 words:
STEP DONE: yes, no, or partly
GOOD: what's right for this step
MISSING: what's still missing for this step, with line numbers (or "nothing")
NEXT: a hint for what to do next, without writing the code
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

/** Pair mode, at the end: review the learner's test plan (their QA strength). */
export function testPlanMessages({ goal, plan, ctx }) {
  return [
    { role: "system", content: mentorRules(ctx) },
    {
      role: "user",
      content:
`We just finished building: ${goal}
Here is how I would test it:
<<<
${plan}
>>>

In under 120 words: what's good about my test plan, which important cases are missing (think: empty input, wrong types, very big or negative values, boundaries), and one test I should add first. End with one last line:
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

/** Reads a guided-session plan: { goal, steps, concepts, firstStep }. Works with "1. a 2. b" on one line too. */
export function parsePlan(answer) {
  const text = String(answer);
  const section = (label, next) => text.match(new RegExp(`${label}\\**\\s*:\\s*([\\s\\S]*?)(?=\\n\\s*\\**(?:${next})\\**\\s*:|$)`, "i"))?.[1]?.trim() ?? "";
  const goal = section("GOAL", "PLAN|CONCEPTS|STEP 1|TEST IT|SAY");
  const planBlock = section("PLAN", "CONCEPTS|STEP 1|TEST IT|SAY");
  const steps = [...planBlock.matchAll(/(?:^|\s)\d+[.)]\s+(.+?)(?=\s+\d+[.)]\s|\n|$)/g)]
    .map((m) => m[1].trim().replace(/^\*\*|\*\*$/g, ""))
    .filter(Boolean)
    .slice(0, 8);
  return {
    goal,
    steps,
    concepts: section("CONCEPTS", "STEP 1|TEST IT|SAY"),
    firstStep: section("STEP 1", "TEST IT|SAY"),
  };
}

/** "STEP DONE: yes" → "yes" (also "no" / "partly"), or null if the AI didn't say. */
export function parseStepVerdict(answer) {
  return String(answer).match(/STEP DONE\**\s*:\s*\**\s*(yes|no|partly)/i)?.[1]?.toLowerCase() ?? null;
}

const LABELS = { "GOOD": "good", "FIX": "fix", "HINT": "hint", "TEST IT": "test", "SAY": "say" };
const LABEL_LINE = /^[\s>*_-]*(GOOD|FIX|HINT|TEST IT|SAY)[\s*_]*:[\s*_]*(.*)$/i;

/** Splits a Learning Mode review into its parts: { good, fix, hint, test, say }. Missing parts are left out. */
export function parseSections(answer) {
  const sections = {};
  let current = null;
  for (const line of String(answer).split(/\r?\n/)) {
    const match = line.match(LABEL_LINE);
    if (match) {
      current = LABELS[match[1].toUpperCase()];
      sections[current] = match[2].trim();
    } else if (current && line.trim()) {
      sections[current] += `\n${line.trim()}`;
    }
  }
  for (const key of Object.keys(sections)) {
    sections[key] = sections[key].replace(/^["“]|["”]$/g, "").trim();
  }
  return sections;
}

const ENGINEERING_KEYS = { A: "current", B: "review", C: "implementation", D: "explanation", E: "alternatives", F: "exercise" };
const ENGINEERING_HEADING = /^\s*(?:#{1,6}\s*|\*\*)\s*([A-F])[.)]\s*(.*?)\**\s*$/;

/**
 * Splits an Engineering Review into { current, review, implementation, explanation, alternatives, exercise }
 * plus code: { language, code } taken from section C.
 */
export function parseEngineering(answer) {
  const result = {};
  let current = null;
  for (const line of String(answer).split(/\r?\n/)) {
    const heading = line.match(ENGINEERING_HEADING);
    if (heading) {
      current = ENGINEERING_KEYS[heading[1]];
      result[current] = "";
      continue;
    }
    if (LABEL_LINE.test(line) && /SAY/i.test(line.match(LABEL_LINE)[1])) {
      current = null;
      continue;
    }
    if (current) result[current] += `${line}\n`;
  }
  for (const key of Object.keys(result)) result[key] = result[key].trim();
  const block = result.implementation?.match(/```([\w-]*)\n([\s\S]*?)```/);
  result.code = block ? { language: block[1], code: block[2] } : null;
  return result;
}

/** The sentence to read aloud: the "SAY:" part, or the first two sentences if there isn't one. */
export function extractSay(answer) {
  const { say } = parseSections(answer);
  if (say) return say;
  const prose = String(answer).replace(/```[\s\S]*?```/g, " ").replace(/^\s*#{1,6}.*$/gm, " ");
  const sentences = prose.replace(/\s+/g, " ").match(/[^.!?]+[.!?]+/g) ?? [prose];
  return sentences.slice(0, 2).map((s) => s.trim()).join(" ").trim();
}

// ---------- Phase 4.5: Code with me ----------
// Kiritan writes code WITH you: she returns complete files, code checks them, and you accept or reject.

const CODE_TASKS = {
  fix: "Fix the problems listed below. Change as little as possible and keep my style and names.",
  write: "Write the code I describe below, inside my file. Keep everything else in the file as it is.",
  tests: "Write automated tests for my code, using Node's built-in test runner (node:test and node:assert/strict). Cover normal cases, edge cases (empty, missing or wrong input) and one case that should fail loudly if the code is wrong. Put them in a NEW test file next to my file, and import my code with a relative path. If my file doesn't export anything, also give my file with the smallest change that exports the functions under test.",
  step: "Write the code for this ONE step of our plan. Only this step: the next steps come later.",
};

export function codeTaskMessages({ kind, instruction = "", fileLabel, codeLanguage = "JavaScript", code, problems = "", testsText = "", projectFiles = [], testFileLabel = "", ctx }) {
  const fence = FENCES[codeLanguage] ?? "";
  const filesPart = projectFiles.length ? `Other files in this folder: ${projectFiles.join(", ")}\n\n` : "";
  const facts = [problems && `Problems VS Code / Node reported:\n${problems}`, testsText && `Test results:\n${testsText}`].filter(Boolean).join("\n\n");
  return [
    {
      role: "system",
      content: `${mentorRules(ctx)}
- Code with me: the learner asked you to WRITE code. Write complete, correct, simple code at their level (Stage ${ctx.stage ?? 1}): clear names, small functions, comments only where the WHY isn't obvious.
- Never invent libraries or APIs. Plain JavaScript and Node's built-in modules only, unless the file already uses something else.
- Your code is run and tested before the learner sees it, so it has to really work.`,
    },
    {
      role: "user",
      content:
`${CODE_TASKS[kind] ?? CODE_TASKS.write}
${instruction ? `\nWhat I want: ${instruction}\n` : ""}
My file ${fileLabel}:
\`\`\`${fence}
${code}
\`\`\`

${filesPart}${facts ? `${factsBlock(facts)}` : ""}Answer in exactly this format:
PLAN: one or two sentences: what you changed and why
FILE: ${kind === "tests" && testFileLabel ? testFileLabel : fileLabel}
\`\`\`${fence}
the COMPLETE file, every line, ready to save (no "..." and no line numbers)
\`\`\`
(Add another FILE: path line and code block only if you must create or change a second file in the same folder.)
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

/**
 * Reads a Code-with-me answer: { plan, say, files: [{ path, code }] }.
 * A code block without a FILE: line belongs to defaultPath.
 */
export function parseCodeProposal(answer, defaultPath) {
  const text = String(answer ?? "");
  const files = [];
  const pattern = /(?:^|\n)[\s>*_]*FILE[\s*_]*:[\s*_]*`?([^\n`*]+?)`?[\s*_]*\n+```[^\n]*\n([\s\S]*?)```/gi;
  for (const match of text.matchAll(pattern)) {
    // Teaching notes (Phase 4.6): "NOTES:" bullets right after the code block, until the next section.
    const after = text.slice(match.index + match[0].length);
    const notesBlock = after.match(/^\s*[\s>*_]*NOTES[\s*_]*:[\s*_]*\n?([\s\S]*?)(?=\n[\s>*_]*(?:FILE|PACKAGES|RUN|SAY|PLAN)[\s*_]*:|$)/i);
    const notes = notesBlock ? notesBlock[1].split("\n").map((l) => l.replace(/^\s*[-*•]\s*/, "").trim()).filter(Boolean).slice(0, 8) : [];
    files.push({ path: match[1].trim(), code: ensureNewline(match[2]), notes });
  }
  if (!files.length) {
    const block = text.match(/```[^\n]*\n([\s\S]*?)```/);
    if (block && defaultPath) files.push({ path: defaultPath, code: ensureNewline(block[1]), notes: [] });
  }
  const prose = text.replace(/```[\s\S]*?```/g, " ").replace(/^[\s>*_]*FILE[\s*_]*:.*$/gim, "");
  const plan = prose.match(/^[\s>*_]*PLAN[\s*_]*:[\s*_]*(.+)$/im)?.[1]?.trim() ?? "";
  const packages = (prose.match(/^[\s>*_]*PACKAGES[\s*_]*:[\s*_]*(.+)$/im)?.[1] ?? "")
    .split(/[,\s]+/).map((p) => p.replace(/[`*]/g, "").trim()).filter((p) => /^(@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*(@[\w.^~-]+)?$/i.test(p) && !/^(none|npm|install|-)$/i.test(p));
  const run = prose.match(/^[\s>*_]*RUN[\s*_]*:[\s*_]*(.+)$/im)?.[1]?.trim() ?? "";
  return { plan, say: parseSections(prose).say ?? "", files, packages, run, prose: prose.replace(/\n{3,}/g, "\n\n").trim() };
}

// ---------- Phase 4.6: the project planner and build steps ----------

// M1 Step 4 (decision A), measured on gemma3:4b: the prompt contains NO "no database" wording anywhere (the model
// copied it 6 times out of 6, even from a rule saying when to use it), and the steps header is exactly "STEPS:"
// (a longer header was copied back with extra words). See docs/m1-baseline.md.
export function projectPlanMessages({ goal, existingTree = "", ctx }) {
  const existing = existingTree ? `This project already exists. Its files:\n${existingTree}\nPlan the work INSIDE it (keep what's there).\n\n` : "";
  return [
    {
      role: "system",
      content: `${mentorRules(ctx)}
- You are planning a software project like a senior engineer, for a beginner who will build it step by step with you.
- Prefer a simple, standard, professional stack. For web APIs and backends: Node.js + Express + PostgreSQL (the "pg" package, plain SQL migrations, no ORM) + dotenv. Only choose something else if the goal clearly needs it.
- Keep it small: the smallest project that does the job well. 4 to 8 steps, each one testable on its own.
- If the stack uses PostgreSQL, the DATABASE part MUST contain a CREATE TABLE statement for every table the project needs.
- Migrations are plain SQL files: db/migrations/001_create_products.sql (never .js).
- Every step names the files it creates or changes: (files: a, b).
- Secrets (database passwords) go in .env, with a .env.example placeholder. Never in code.`,
    },
    {
      role: "user",
      content:
`I want to build: ${goal}

${existing}Answer in exactly this format:
PROJECT: a short-kebab-case-name
SUMMARY: two or three sentences: what it does and for whom
STACK: the technologies, comma-separated
QUESTIONS: up to 2 questions only if something important is unclear, otherwise: none
FILE TREE:
\`\`\`text
project-name/
  folders/ and files, indented by 2 spaces per level, folders end with /
\`\`\`
DATABASE:
\`\`\`sql
the complete PostgreSQL schema: CREATE TABLE statements with primary keys, foreign keys, NOT NULL and CHECK constraints
\`\`\`
ENDPOINTS:
- METHOD /path: what it does (or "none")
STEPS:
1. Step title (files: file1, file2): what gets built and how to test it
2. Step title (files: file3): what gets built and how to test it
(4 to 8 numbered steps in total, one per line)
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

/**
 * M1 Step 4 (the learner's decision A): deterministic checks of a plan from the LOCAL model (gemma3:4b once wrote a
 * 1-step plan with "-- no database" for a PostgreSQL stack and .js migrations). Code checks, the AI doesn't.
 * Returns [{ ok: false, label }] warnings (empty = no problem found). They never block "Start building".
 */
export function planProblems(plan, goal = "") {
  const problems = [];
  const warn = (label) => problems.push({ ok: false, label: `⚠ ${label}` });
  const n = plan.steps.length;
  if (n < 4) warn(`The plan has only ${n} step${n === 1 ? "" : "s"}; a good plan has 4 to 8. Press 🏗 Plan again, or add steps yourself.`);
  else if (n > 8) warn(`The plan has ${n} steps; 4 to 8 are easier to build and test one at a time.`);
  if (/postgres|\bpg\b/i.test(plan.stack) && !/create\s+table/i.test(plan.sql)) {
    warn("The stack says PostgreSQL, but the plan has no CREATE TABLE. Press 🏗 Plan again (or write the schema in the database step).");
  }
  const badMigrations = plan.paths.filter((p) => /(^|\/)migrations\//i.test(p) && !/\.sql$/i.test(p));
  if (badMigrations.length) warn(`Migrations should be plain .sql files, not ${badMigrations.map((p) => p.split("/").pop()).join(", ")}.`);
  if (/\b(api|backend|server|endpoints?)\b/i.test(goal) && !plan.endpoints.length) warn("You asked for an API, but the plan lists no endpoints.");
  const noFiles = plan.steps.map((s, i) => (s.files.length ? null : i + 1)).filter(Boolean);
  if (noFiles.length) warn(`Step${noFiles.length > 1 ? "s" : ""} ${noFiles.join(", ")} ${noFiles.length > 1 ? "don't" : "doesn't"} say which files ${noFiles.length > 1 ? "they create" : "it creates"} (🏗 Build this step needs them).`);
  if (!plan.paths.length) warn("The file tree is missing. Press 🏗 Plan again.");
  return problems;
}

/** Reads a plan answer into { name, summary, stack, questions, tree, paths, sql, endpoints, steps, say }. */
export function parseProjectPlan(answer) {
  const text = String(answer ?? "");
  const field = (name) => text.match(new RegExp(`^[\\s>*_]*${name}[\\s*_]*:[\\s*_]*(.+)$`, "im"))?.[1]?.trim() ?? "";
  const block = (name) => text.match(new RegExp(`${name}[\\s*_]*:[\\s*_]*\\n+\`\`\`[a-z]*\\n([\\s\\S]*?)\`\`\``, "i"))?.[1] ?? "";
  const tree = block("FILE TREE").replace(/\s+$/, "");
  const sql = block("DATABASE").trim();
  // "STEPS:" or "STEPS (4 numbered steps):": a small model sometimes copies extra words into the header (M1 Step 4).
  const endpointsText = text.match(/ENDPOINTS[\s*_]*:[\s*_]*\n([\s\S]*?)(?=\n[\s>*_]*STEPS[^:\n]*:|$)/i)?.[1] ?? "";
  const endpoints = endpointsText.split("\n").map((l) => l.match(/^\s*[-*•]\s*`?(GET|POST|PUT|PATCH|DELETE)\s+(\S+?)`?\s*[:–—-]\s*(.+)$/i)).filter(Boolean)
    .map((m) => ({ method: m[1].toUpperCase(), path: m[2], text: m[3].trim() }));
  const stepsText = text.match(/STEPS[^:\n]*:[\s*_]*\n([\s\S]*?)(?=\n[\s>*_]*SAY[\s*_]*:|$)/i)?.[1] ?? "";
  const steps = stepsText.split("\n").map((l) => l.match(/^\s*(\d+)[.)]\s+(.+)$/)).filter(Boolean).map((m) => {
    const line = m[2].replace(/\*\*/g, "").trim();
    const files = (line.match(/\(files?:\s*([^)]+)\)/i)?.[1] ?? "").split(",").map((f) => f.trim()).filter(Boolean);
    return { text: line.replace(/\s*\(files?:[^)]+\)/i, ""), files };
  }).slice(0, 10);
  const questions = field("QUESTIONS");
  return {
    name: (field("PROJECT").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "my-project").slice(0, 40),
    summary: field("SUMMARY"),
    stack: field("STACK"),
    questions: /^(none|no|-|n\/a)\.?$/i.test(questions) ? "" : questions,
    tree,
    paths: treePaths(tree),
    sql: /^--\s*no database/i.test(sql) ? "" : sql,
    endpoints,
    steps,
    say: parseSections(text.replace(/```[\s\S]*?```/g, " ")).say ?? "",
  };
}

/** "shop/\n  src/\n    server.js" → ["src/server.js"] (paths inside the project, files only). */
export function treePaths(tree) {
  // Box-drawing trees ("├── ") and plain indented trees use different indent sizes, so the levels
  // are learned from the tree itself: each distinct indentation width is one level deeper.
  const rows = String(tree).split("\n")
    .map((raw) => raw.replace(/[│├└─┬┼|`]/g, " ").replace(/\s+#.*$/, "").replace(/\s+$/, ""))
    .filter((l) => l.trim())
    .map((l) => ({ indent: l.length - l.trimStart().length, name: l.trim() }));
  if (!rows.length) return [];
  // The first line is the project folder only if everything else is indented under it.
  const rootIsFolder = rows[0].name.endsWith("/") && rows.slice(1).every((r) => r.indent > rows[0].indent);
  const body = rootIsFolder ? rows.slice(1) : rows;
  const widths = [...new Set(body.map((r) => r.indent))].sort((a, b) => a - b);
  const stack = [];
  const files = [];
  for (const row of body) {
    const depth = widths.indexOf(row.indent);
    stack.length = Math.min(stack.length, depth);
    if (row.name.endsWith("/")) stack[depth] = row.name.slice(0, -1);
    else files.push([...stack.slice(0, depth), row.name].join("/"));
  }
  return files.filter((f) => f && !/\.\.|^\/|\/\//.test(f)).slice(0, 80);
}

export function buildStepMessages({ plan, step, index, existingTree = "", existingFiles = [], projectLabel, ctx }) {
  const filesPart = existingFiles.map((f) => `FILE NOW: ${f.path}\n\`\`\`\n${f.code}\n\`\`\``).join("\n\n");
  return [
    {
      role: "system",
      content: `${mentorRules(ctx)}
- Code with me, building a project step by step. Write complete, working, professional code at the learner's level: clear names, small functions, input validation, async/await, parameterized SQL ($1, $2) only, secrets from process.env (dotenv), proper HTTP status codes.
- After each file, add NOTES that TEACH: name each important construct with its technical term and say what it does in plain words.
- Never invent packages or APIs. Your code is checked before the learner sees it.`,
    },
    {
      role: "user",
      content:
`Project: ${plan.name}. ${plan.summary}
Stack: ${plan.stack}
Planned file tree:
${plan.tree}
${plan.sql ? `Database schema:\n${plan.sql}\n` : ""}${plan.endpoints.length ? `Endpoints:\n${plan.endpoints.map((e) => `${e.method} ${e.path}: ${e.text}`).join("\n")}\n` : ""}
All steps: ${plan.steps.map((s, i) => `${i + 1}. ${s.text}`).join(" | ")}

Now write ONLY step ${index + 1}: ${step.text}${step.files.length ? ` (files: ${step.files.join(", ")})` : ""}
${existingTree ? `\nFiles that exist now:\n${existingTree}\n` : "\nThe project folder is empty so far.\n"}
${filesPart ? `${filesPart}\n` : ""}
Answer in exactly this format (paths relative to the project folder ${projectLabel}):
PLAN: one or two sentences: what this step adds
FILE: relative/path/to/file.js
\`\`\`
the COMPLETE file, every line (no "..." and no line numbers)
\`\`\`
NOTES:
- term: what it does, in plain words (2 to 5 notes per file)
(repeat FILE + code + NOTES for each file this step creates or changes; SQL migrations go in db/migrations/NNN_name.sql)
PACKAGES: npm packages this step needs, space-separated (or none)
RUN: the exact command(s) to try this step, and what you should see
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

function ensureNewline(code) {
  return code.endsWith("\n") ? code : `${code}\n`;
}

// ---------- Phase 4.6: the Git coach ----------

/** A commit message from the REAL changes (secrets were already removed from the diff). */
export function commitMessageMessages({ branch, stat, diff, recent = [], ctx }) {
  return [
    {
      role: "system",
      content: `${mentorRules(ctx)}
- You are coaching Git. Write ONE commit message for the changes below, in the Conventional Commits style used at real companies:
  type(optional scope): short summary in the imperative mood ("add", not "added"), under 60 characters, no period.
  Types: feat (new feature), fix (bug fix), docs, test, refactor, chore (setup/config), style.
- Describe only what the diff really shows.`,
    },
    {
      role: "user",
      content:
`Branch: ${branch || "unknown"}
${recent.length ? `Recent commit messages:\n${recent.join("\n")}\n` : "This would be the first commit.\n"}
Changed files:
${stat}

The changes (some lines may be cut):
\`\`\`diff
${diff}
\`\`\`

Answer in exactly this format:
MESSAGE: the commit message
WHY: one sentence: why this is a good message (teach the learner)
${sayRule(ctx.voiceLanguage)}`,
    },
  ];
}

export function parseCommitMessage(answer) {
  const text = String(answer ?? "");
  const message = (text.match(/^[\s>*_]*MESSAGE[\s*_]*:[\s*_]*`?(.+?)`?\s*$/im)?.[1] ?? "").replace(/^["']|["']$/g, "").trim().slice(0, 100);
  return { message, why: text.match(/^[\s>*_]*WHY[\s*_]*:[\s*_]*(.+)$/im)?.[1]?.trim() ?? "", say: parseSections(text).say ?? "" };
}
