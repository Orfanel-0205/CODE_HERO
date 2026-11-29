// The floating window's screen: shows reviews, your code and today's progress,
// and moves the character while she talks.
"use strict";

const api = window.mentor;
const $ = (id) => document.getElementById(id);
const el = (tag, className) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
};

const ui = {
  streaming: "",
  code: "",
  file: "",
  status: null,
  bubbleTimer: null,
  audio: null,
  audioContext: null,
  frame: 0,
  working: false,  // the AI is working on something
  speaking: false, // she's talking
  editor: null,    // what VS Code says is open (Phase 2)
  teaching: null,  // the Teacher's snapshot: mode, Teach/Pair/Debug sessions, hint ladder (Phase 3)
  // Phase 4: the speech being played, sentence by sentence
  speech: { turn: 0, minTurn: 0, queue: [], played: 0, expected: null, paused: false, full: "" },
  speechSpeed: 1,
  voiceInput: { engine: null, checking: true, hotkey: null, maxSeconds: 15 },
  recording: null, // the microphone recording in progress
  proposal: null,  // the latest Code-with-me proposal (Phase 4.5)
  live: [],        // the latest live comments (Phase 4.6)
};

const ICONS = {
  review: "📝", question: "💬", screenshot: "👀", watch: "📺", explain: "🔍", terminal: "⌨️", guided: "🧭", problem: "💡",
  quiz: "🎯", tests: "🧪", hint: "💡", teach: "🎓", pair: "🤝", debug: "🐞", "debug-read": "🐞",
};
const TEACHING_KINDS = ["teach", "hint", "pair"]; // their answers move into the mode panel when done
const CHIPS = {
  "Incorrect": "incorrect",
  "Works but incomplete": "incomplete",
  "Maintainability": "maintainability",
  "Production risk": "risk",
  "Optional": "optional",
};

// ---------- Events from the mentor ----------

const handlers = {
  info: ({ message, level }) => setStatus(message, level),
  ready: (d) => { // M1 Step 6: without Ollama, don't promise a review
    if (d?.ai === "none") setStatus("Ready, but no AI answers until Ollama runs. Lesson runs, tests and live comments work.", "warn");
    else if (d?.ai === "general-only") setStatus("Ready, but until Ollama runs only 🌐 general questions can be answered.", "warn");
    else setStatus("Ready! Save a file and I'll review it.", "ok");
  },
  state: applyStatus,
  portrait: setPortrait,
  credit: (text) => { $("credit").textContent = text; },
  countdown: (seconds) => setStatus(`Taking a screenshot in ${seconds}...`, "warn"),
  queued: ({ position, auto }) => { if (!auto) setStatus(`Got it. Number ${position} in line.`, "dim"); },
  checking: ({ file }) => setStatus(`Running real checks on ${file}...`, "dim"),
  "job-start": startJob,
  evidence: showEvidence,
  loading: () => setStatus("Loading the AI model. After a break this takes about a minute...", "dim"),
  thinking: () => setStatus("Thinking it through...", "dim"),
  token: addToken,
  "job-done": finishJob,
  "job-cancelled": () => {
    setWorking(false);
    setCharacter("idle");
    const body = $("review-body");
    body.append(el("br"));
    const note = el("em");
    note.textContent = "⏹ Stopped.";
    body.append(note);
  },
  "job-error": ({ message }) => {
    setWorking(false);
    setCharacter("idle");
    setStatus(message, "error");
    showBubble(message, 12000);
  },
  stopped: () => stopVoice(),
  activity: ({ today, stats }) => renderToday(today, stats),
  resources: renderResources,
  "watch-ok": ({ app }) => setStatus(`Looked at your screen (${app}): all good.`, "dim"),
  "provider-usage": renderUsage,
  proposal: renderProposal,
  "code-gate": renderCodeGate,
  live: renderLive,
  "project-plan": renderPlan,
  "git-coach": renderGit,
  "db-status": renderDb,
  "audit-status": renderAudit,
  "sandbox-status": renderSandbox,
  "job-reset": ({ model }) => { // Groq failed halfway, so the local model starts the answer again
    ui.streaming = "";
    $("review-body").textContent = "…";
    $("review-model").textContent = model;
  },
  "speak-chunk": onSpeechChunk,
  "speak-chunks-done": onSpeechDone,
  "speech-control": ({ action }) => (action === "pause" ? pauseSpeech() : resumeSpeech()),
  "voice-toggle": toggleRecording,
  "voice-input": setVoiceInput,
  "speak-start": ({ text }) => { // the Windows voice (used when VOICEVOX isn't running)
    stopVoice();
    showBubble(text);
    setCharacter("talking-simple");
    setSpeaking(true);
  },
  "speak-end": () => {
    setCharacter("idle");
    setSpeaking(false);
    hideBubbleSoon();
  },
  "speak-stop": stopVoice,
  editor: updateEditor,
  teaching: renderTeaching,
  tests: renderTests,
  "editor-connection": ({ connected }) => setBadge(connected),
  terminal: ({ commandLine, exitCode }) => {
    if (exitCode !== 0) setStatus(`⌨ \`${commandLine}\` failed (exit code ${exitCode ?? "?"})`, "warn");
    else setStatus(`⌨ \`${commandLine}\` ran fine`, "dim");
  },
};

api.onEvent((type, data) => handlers[type]?.(data));
init();

async function init() {
  setupTabs();
  setupButtons();
  setupClickThrough();
  restoreCollapsed();
  const data = await api.init();
  applyStatus(data.status);
  setVoiceButton(data.voiceOn);
  if (data.portrait) setPortrait(data.portrait);
  if (data.credit) $("credit").textContent = data.credit;
  renderToday(data.today, data.stats);
  if (data.editor?.file) updateEditor(data.editor);
  if (data.teaching) renderTeaching(data.teaching);
  renderUsage(data.providerUsage);
  for (const event of data.live ?? []) renderLive(event);
  if (data.plan) renderPlan(data.plan);
  renderDb(data.db);
  renderAudit(data.audit);
  renderSandbox(data.sandbox);
  ui.speechSpeed = data.speechSpeed ?? 1;
  updateSpeechControls();
  if (data.voiceInput) setVoiceInput(data.voiceInput);
}

// ---------- VS Code (live context, no AI) ----------

function setBadge(connected) {
  const badge = $("vscode-badge");
  badge.classList.toggle("on", Boolean(connected));
  badge.title = connected
    ? `VS Code is connected${ui.editor?.file ? `: ${ui.editor.file}` : ""}`
    : "VS Code isn't connected. Install the Kiritan extension (kiritan-vscode).";
}

function updateEditor(summary) {
  ui.editor = summary;
  setBadge(summary.connected !== false);
  updateProblemChip();
  // Show the live file in the Code tab, unless an answer is being worked on right now.
  if (summary.content != null && !ui.working) {
    ui.code = summary.content;
    ui.file = summary.file;
    renderCode($("code-view"), ui.code, null, editorMarks());
    const where = summary.cursor?.line ? ` · line ${summary.cursor.line}` : "";
    $("code-file").textContent = `🔗 Live from VS Code: ${summary.file}${where}${summary.dirty ? " · unsaved" : ""}`;
  }
}

function editorMarks() {
  const e = ui.editor;
  if (!e || e.file !== ui.file) return {};
  return { problems: new Set((e.problems ?? []).map((p) => p.line)), cursor: e.cursor?.line ?? null };
}

function updateProblemChip() {
  const chip = $("problem-chip");
  const problems = ui.editor?.problems ?? [];
  const first = problems.find((p) => p.severity === "error") ?? problems[0];
  if (!first || ui.working) {
    chip.classList.add("hidden");
    return;
  }
  const more = problems.length > 1 ? ` (+${problems.length - 1} more)` : "";
  $("problem-text").textContent = `💡 VS Code: line ${first.line}: ${first.message}${more}`;
  chip.classList.remove("hidden");
}

// ---------- Reviews ----------

function startJob(job) {
  ui.streaming = "";
  setWorking(true);
  // A decided proposal (or an answered question card) steps aside for the new job; a waiting one stays.
  const proposalPanel = $("proposal-panel");
  if (proposalPanel.dataset.kind !== "gate" && ui.proposal?.status !== "pending" && ui.proposal?.status !== "applying") proposalPanel.classList.add("hidden");
  if (job.kind !== "git") $("git-panel").classList.add("hidden");
  if (job.kind === "plan" || $("plan-panel").querySelector("#btn-plan-start") === null) $("plan-panel").classList.add("hidden");
  updateProblemChip();
  $("answer-area").classList.remove("hidden");
  showTab("review");
  $("review-title").textContent = job.title;
  $("review-model").textContent = job.reviewMode === "engineering" ? `🛠 ${job.model}` : job.model;
  $("review-body").textContent = "…";
  $("review-snippet").classList.add("hidden");
  $("fact-notes").classList.add("hidden");
  $("evidence").classList.add("hidden");
  if (job.code != null) {
    ui.code = job.code;
    ui.file = job.file ?? "";
    $("code-file").textContent = ui.file;
    renderCode($("code-view"), ui.code, null);
    $("code-dot").classList.add("hidden");
  }
  setCharacter("thinking");
  setStatus(job.kind === "review" ? `Checking ${job.file}...` : "Working on it...", "dim");
}

// What really happened when Kiritan ran your code (facts, not AI).
function showEvidence({ status, headline }) {
  const box = $("evidence");
  // "blocked" (M0 Step 5): the sandbox stopped something the code tried, like writing outside its folder.
  const icon = status === "ok" ? "✓" : status === "error" ? "✖" : status === "timeout" ? "⏱" : status === "blocked" ? "⚠" : "·";
  box.textContent = `${icon} ${headline}`;
  box.className = `evidence ${status === "ok" ? "ok" : ["error", "timeout", "blocked"].includes(status) ? "error" : "neutral"}`;
}

function addToken(piece) {
  ui.streaming += piece;
  $("review-body").textContent = ui.streaming;
  const content = $("content");
  content.scrollTop = content.scrollHeight;
}

function finishJob(job) {
  setWorking(false);
  setCharacter("idle");
  updateProblemChip();
  $("review-model").textContent = job.reviewMode === "engineering" ? `🛠 ${job.model}` : job.model; // who really answered
  renderAnswer(job);
  const lineCount = ui.code ? ui.code.split(/\r?\n/).length : 0;
  const pointsAtCode = ["review", "problem", "terminal", "explain"].includes(job.kind);
  if (pointsAtCode && job.fixLine && job.fixLine <= lineCount && (!job.file || job.file === ui.file)) {
    if (job.reviewMode !== "engineering") renderSnippet(job.fixLine);
    renderCode($("code-view"), ui.code, job.fixLine, editorMarks());
    $("code-dot").classList.remove("hidden");
  }
  const notes = $("fact-notes");
  if (job.notes?.length) {
    // Notes about which brain answered (☁) and privacy notes (🔑, found by code) aren't fact checks,
    // so they get their own lines.
    const brainNotes = job.notes.filter((n) => n.startsWith("☁"));
    const keyNotes = job.notes.filter((n) => n.startsWith("🔑"));
    const checkNotes = job.notes.filter((n) => !n.startsWith("☁") && !n.startsWith("🔑"));
    notes.textContent = [...brainNotes, ...keyNotes, checkNotes.length ? `🛡 Fact check: ${checkNotes.join("\n")}` : ""].filter(Boolean).join("\n");
    notes.classList.remove("hidden");
  }
  $("content").scrollTop = 0;
  setStatus(`Done in ${job.seconds}s · ${job.model}`, "ok");
  if (job.summary) showBubble(job.summary, 15000);
  // Teaching answers live in their panel (Teach step 5, hints, Pair checks), so the plain answer area steps aside.
  if (TEACHING_KINDS.includes(job.kind)) $("answer-area").classList.add("hidden");
}

function renderAnswer(job) {
  const body = $("review-body");
  body.replaceChildren();
  if (job.reviewMode === "engineering" && job.engineering && Object.keys(job.engineering).length > 1) {
    renderEngineering(body, job);
    return;
  }
  const s = job.sections ?? {};
  const parts = [["good", "Good"], ["fix", "Fix"], ["hint", "Hint"], ["test", "Test it"]];
  if (!parts.some(([key]) => s[key])) {
    // Questions and screenshots are free text, not GOOD/FIX sections.
    renderRichText(body, withoutSayLine(job.answer));
    return;
  }
  for (const [key, label] of parts) {
    if (!s[key]) continue;
    const box = el("div", `section ${key}`);
    const title = el("div", "label");
    title.textContent = label;
    const text = el("div", "text");
    renderRichText(text, s[key]); // short code inside a section shows as a code block, not raw ```
    box.append(title, text);
    body.append(box);
  }
}

// Engineering Review Mode: A–F. Section A shows your REAL code (from the file, not the AI's copy).
function renderEngineering(body, job) {
  const e = job.engineering;
  const section = (letter, title, fill) => {
    const box = el("div", "eng-section");
    const h = el("h4");
    h.textContent = `${letter}. ${title}`;
    box.append(h);
    fill(box);
    body.append(box);
  };
  section("A", "Your current code", (box) => {
    if (e.current) renderRichText(box, e.current);
    if (ui.code) {
      const view = el("div", "code-view");
      renderCode(view, ui.code, job.fixLine);
      box.append(view);
    }
  });
  if (e.review) section("B", "Review", (box) => renderRichText(box, e.review));
  section("C", "Senior engineer's implementation", (box) => {
    if (e.code) {
      const pre = el("pre", "code-block");
      pre.textContent = e.code.code.trimEnd();
      box.append(pre);
    } else if (e.implementation) {
      renderRichText(box, e.implementation);
    } else {
      box.append("(missing)");
    }
    if (job.implementationCheck) {
      const check = el("div", `impl-check ${job.implementationCheck.ok ? "ok" : "bad"}`);
      check.textContent = job.implementationCheck.label;
      box.append(check);
    }
  });
  if (e.explanation) section("D", "Explanation of changes", (box) => renderRichText(box, e.explanation));
  if (e.alternatives) section("E", "Alternative approaches", (box) => renderRichText(box, e.alternatives));
  if (e.exercise) section("F", "Practical exercise", (box) => renderRichText(box, e.exercise));
}

function withoutSayLine(text) {
  return String(text).split(/\r?\n/).filter((line) => !/^[\s>*_-]*SAY[\s*_]*:/i.test(line)).join("\n").trim();
}

// A tiny, safe Markdown reader: ### headings, ```code blocks```, `inline code`, **bold**, *italic*, [labels].
// It builds real elements (never innerHTML), so text from the AI can't inject anything.
function renderRichText(container, text) {
  const pieces = String(text).split(/```[\w-]*\n?([\s\S]*?)```/g);
  pieces.forEach((piece, i) => {
    if (i % 2 === 1) {
      const pre = el("pre", "code-block");
      pre.textContent = piece.trimEnd();
      container.append(pre);
      return;
    }
    for (const paragraph of piece.split(/\n{2,}/)) {
      if (!paragraph.trim()) continue;
      const heading = paragraph.trim().match(/^#{1,6}\s+(.*)$/);
      if (heading && !paragraph.trim().includes("\n")) {
        const h = el("h4");
        h.textContent = heading[1];
        container.append(h);
        continue;
      }
      const p = el("p");
      // Labels like "GOAL:" or "STEP 1:" (guided sessions) are shown in bold.
      const label = paragraph.trim().match(/^([A-Z][A-Z0-9 ]{1,14}):\s/);
      if (label) {
        const strong = el("strong");
        strong.textContent = `${label[1]}: `;
        p.append(strong);
        appendInline(p, paragraph.trim().slice(label[0].length));
      } else {
        appendInline(p, paragraph.trim());
      }
      container.append(p);
    }
  });
}

function appendInline(parent, text) {
  let last = 0;
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*(?!\s)[^*\n]+?(?<!\s)\*|\[(?:Incorrect|Works but incomplete|Maintainability|Production risk|Optional)\])/g;
  for (const match of text.matchAll(pattern)) {
    parent.append(text.slice(last, match.index));
    const token = match[0];
    let node;
    if (token.startsWith("`")) {
      node = el("code");
      node.textContent = token.slice(1, -1);
    } else if (token.startsWith("**")) {
      node = el("strong");
      node.textContent = token.slice(2, -2);
    } else if (token.startsWith("[")) {
      const label = token.slice(1, -1);
      node = el("span", `chip ${CHIPS[label]}`);
      node.textContent = label;
    } else {
      node = el("em");
      node.textContent = token.slice(1, -1);
    }
    parent.append(node);
    last = match.index + token.length;
  }
  parent.append(text.slice(last));
}

// ---------- Code view with simple syntax colors ----------

const KEYWORDS = new Set(`
  const let var function return if else for while do switch case break continue new class extends
  import from export default try catch finally throw async await of in typeof instanceof delete
  null undefined true false this super yield static get set def elif lambda pass None True False
  and or not is with as echo public private protected fn print`.trim().split(/\s+/));

const TOKEN = /(\/\/.*|\/\*.*?\*\/|<!--.*?-->)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)/g;

function highlight(text) {
  const fragment = document.createDocumentFragment();
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const [token, comment, string, number, word] = match;
    fragment.append(text.slice(last, match.index));
    let cls = null;
    if (comment) cls = "tok-com";
    else if (string) cls = "tok-str";
    else if (number) cls = "tok-num";
    else if (word && KEYWORDS.has(word)) cls = "tok-kw";
    if (cls) {
      const span = el("span", cls);
      span.textContent = token;
      fragment.append(span);
    } else {
      fragment.append(token);
    }
    last = match.index + token.length;
  }
  fragment.append(text.slice(last));
  return fragment;
}

function makeLine(number, text, isHighlighted, marks = {}) {
  const classes = ["line"];
  if (isHighlighted) classes.push("hl");
  else if (marks.problems?.has(number)) classes.push("problem");
  if (marks.cursor === number) classes.push("cursor");
  const row = el("div", classes.join(" "));
  const ln = el("span", "ln");
  ln.textContent = number;
  const src = el("span", "src");
  if (ui.file.endsWith(".py") && text.trimStart().startsWith("#")) {
    const comment = el("span", "tok-com");
    comment.textContent = text;
    src.append(comment);
  } else {
    src.append(highlight(text));
  }
  row.append(ln, src);
  return row;
}

function renderCode(container, code, highlightLine, marks = {}) {
  container.replaceChildren();
  code.split(/\r?\n/).forEach((text, i) => container.append(makeLine(i + 1, text, i + 1 === highlightLine, marks)));
}

function renderSnippet(lineNumber) {
  const lines = ui.code.split(/\r?\n/);
  const from = Math.max(1, lineNumber - 2);
  const to = Math.min(lines.length, lineNumber + 2);
  const box = $("review-snippet");
  box.replaceChildren();
  const head = el("div", "snippet-head");
  head.textContent = `${ui.file} · line ${lineNumber}`;
  const view = el("div", "code-view");
  for (let n = from; n <= to; n++) view.append(makeLine(n, lines[n - 1], n === lineNumber));
  box.append(head, view);
  box.classList.remove("hidden");
}

// ---------- Today ----------

function renderToday(entries = [], stats = {}) {
  const statBox = $("stats");
  statBox.replaceChildren();
  for (const [value, label] of [
    [stats.reviews ?? 0, "reviews"],
    [stats.bugsFound ?? 0, "bugs found"],
    [stats.files ?? 0, "files"],
    [stats.streak ?? 0, "day streak"],
  ]) {
    const stat = el("div", "stat");
    const v = el("div", "value");
    v.textContent = value;
    const l = el("div", "label");
    l.textContent = label;
    stat.append(v, l);
    statBox.append(stat);
  }

  const list = $("activity");
  list.replaceChildren();
  if (!entries.length) {
    const li = el("li", "empty");
    li.textContent = "Nothing yet today. Save a file to get your first review!";
    list.append(li);
    return;
  }
  for (const entry of entries.slice(0, 60)) {
    const li = el("li");
    const head = el("div", "head");
    const time = el("span", "time");
    time.textContent = new Date(entry.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const what = el("span", "what");
    what.textContent = `${ICONS[entry.kind] ?? "•"} ${entry.file ?? entry.title}${entry.reviewMode === "engineering" ? " · full review" : ""}`;
    head.append(time, what);
    const detail = el("div", "detail");
    const hasFix = entry.fix && !/nothing major/i.test(entry.fix);
    detail.textContent = hasFix ? `Fix: ${entry.fix}` : entry.good ? `Good: ${entry.good}` : entry.say;
    li.append(head, detail);
    list.append(li);
  }
}

// ---------- Phase 4.6: Live comments, the project planner, the Git coach, SQL checks ----------

// Live comments: the latest things you wrote, named in technical terms (code-detected, no AI).
function renderLive(event) {
  if (!event) return;
  ui.live.push(event);
  if (ui.live.length > 8) ui.live.shift();
  const feed = $("live-feed");
  const rows = [];
  for (const e of ui.live.slice(-4)) {
    if (e.summary) rows.push(h("div", { class: "live-summary" }, `${e.file}: ${e.summary}`));
    for (const item of e.items) {
      rows.push(h("button", {
        class: `live-item${item.level === "warn" ? " warn" : ""}`,
        title: `${item.term}: ${item.plain}\n(click: Kiritan explains this line in depth)`,
        onclick: () => api.explainLive(item),
      }, h("span", { class: "live-line" }, `L${item.line}`), item.label));
    }
  }
  feed.replaceChildren(h("div", { class: "live-head" }, "🟢 Live: what you just wrote"), ...rows.slice(-7));
  feed.classList.remove("hidden");
}

function renderPlan(plan) {
  const panel = $("plan-panel");
  if (!plan || plan.status === "discarded") {
    panel.classList.add("hidden");
    return;
  }
  const children = [
    h("div", { class: "p-head" }, h("span", {}, `🏗 ${plan.name}`), h("span", { class: "p-status" }, plan.status === "building" ? "building in Pair mode ↑" : plan.existing ? "inside your project" : plan.root)),
    richP(plan.summary, "p-plan"),
    h("div", { class: "p-extra" }, h("strong", {}, "Stack: "), plan.stack),
  ];
  if (plan.questions) children.push(richP(`❓ **Before building:** ${plan.questions} (Answer in the box above and press 🏗 Plan a project again.)`, "p-extra"));
  children.push(h("div", { class: "p-file" }, "File tree"), h("pre", { class: "tree" }, plan.tree));
  if (plan.sql) children.push(h("details", { class: "plan-details" }, h("summary", {}, "🗄 Database (PostgreSQL)"), h("pre", { class: "tree" }, plan.sql)));
  for (const c of plan.checks) children.push(h("div", { class: `p-check${c.ok ? "" : " bad"}` }, c.label));
  if (plan.endpoints.length) children.push(h("div", { class: "p-file" }, "API endpoints"), h("ul", { class: "p-notes" }, plan.endpoints.map((e) => h("li", {}, h("code", {}, `${e.method} ${e.path}`), ` ${e.text}`))));
  children.push(h("div", { class: "p-file" }, "Steps"), h("ol", { class: "p-steps" }, plan.steps.map((s) => h("li", {}, s.text))));
  if (plan.status === "ready") {
    children.push(h("div", { class: "row" },
      h("button", { class: "btn primary", id: "btn-plan-start", onclick: () => api.plan("start") }, "🏗 Start building"),
      h("button", { class: "btn ghost", onclick: () => api.plan("discard") }, "✗ Discard")));
  }
  panel.replaceChildren(...children);
  panel.classList.remove("hidden");
  if (plan.status === "ready") panel.scrollIntoView({ block: "nearest" });
}

function renderGit(view) {
  const panel = $("git-panel");
  if (!view) {
    panel.classList.add("hidden");
    return;
  }
  const head = view.repo
    ? `📝 Commit coach · ${view.branch || "?"}${view.firstCommit ? " (first commit)" : ""} · ${view.files.length} changed file${view.files.length === 1 ? "" : "s"}`
    : `📝 Commit coach · ${view.folder}`;
  const children = [h("div", { class: "p-head" }, h("span", {}, head))];
  for (const w of view.warnings) children.push(h("div", { class: `p-check ${w.level === "danger" ? "bad" : "warn"}` }, `${w.level === "danger" ? "⛔" : "⚠"} ${w.text}`));
  if (view.files.length) children.push(h("ul", { class: "git-files" }, view.files.slice(0, 12).map((f) => h("li", {}, h("span", { class: "git-status" }, f.status), ` ${f.path}`))));
  if (view.message) children.push(h("div", { class: "p-file" }, "Suggested message"), h("pre", { class: "tree" }, view.message));
  if (view.why) children.push(richP(`💡 ${view.why}`, "p-extra"));
  if (view.explanation) children.push(richP(view.explanation, "p-plan"));
  if (view.commands.length) children.push(h("div", { class: "p-file" }, "Run these yourself (VS Code terminal)"), h("pre", { class: "tree commands" }, view.commands.join("\n")));
  panel.replaceChildren(...children);
  panel.classList.remove("hidden");
  showTab("review");
  panel.scrollIntoView({ block: "nearest" });
}

function renderDb(status) {
  const box = $("db-status");
  if (!status) return;
  box.textContent = status.ok
    ? `🐘 SQL checks: ${status.text}. Every migration runs in a test transaction (then it's undone) before you see it.`
    : status.configured ? `🐘 SQL checks are off: ${status.text}` : "🐘 SQL checks: not set up yet (README → PostgreSQL).";
  box.classList.remove("hidden");
}

// M0 Step 5: the sandbox's self-test. Failing is red and visible: then NO code runs at all (fail closed).
function renderSandbox(status) {
  const box = $("sandbox-status");
  if (!status) return;
  const bad = status.state === "unavailable";
  box.textContent = status.state === "ok"
    ? `🔒 Sandbox: self-test passed (seat belt, not a security boundary${status.tier === "T1+T2" ? "; plus a firewall rule for its own node.exe" : ""}). Your lesson files, tests and Kiritan's own code run only inside it.`
    : bad
      ? `🔒 Sandbox unavailable, so Kiritan won't run any code: ${status.message}`
      : "🔒 Sandbox: self-test running…";
  box.classList.toggle("bad", bad);
  box.classList.remove("hidden");
  if (bad) showBubble("🔒 The sandbox self-test failed, so I won't run any code. Look at the Today tab.", 12000);
}

// M0 Step 3: the audit log's check at startup. A failure is red and stays visible; it's never only in a log file.
function renderAudit(status) {
  const box = $("audit-status");
  if (!status || status.state === "off") {
    box.classList.add("hidden");
    return;
  }
  const bad = status.state === "failed" || status.state === "unverifiable";
  const reset = 'npm.cmd --prefix mentor run audit:reset -- --reason "what happened"';
  let text;
  if (status.state === "failed") text = `🛡 Audit check FAILED: ${status.message}. Recording is paused and nothing was re-anchored. After you've looked at it: ${reset}`;
  else if (status.state === "unverifiable") text = `🛡 The audit log can't be checked: ${status.message} To start a new chain: ${reset}`;
  else text = `🛡 Audit log: ${status.message} (detection, not prevention: it shows changes, it doesn't stop them).`;
  if (status.aclWarning) text += ` ⚠ ${status.aclWarning}`;
  box.textContent = text;
  box.classList.toggle("bad", bad || Boolean(status.aclWarning));
  box.classList.remove("hidden");
  if (bad) showBubble("🛡 The audit check failed. Look at the Today tab.", 12000);
}

// ---------- Code with me (Phase 4.5) ----------
// Kiritan proposes complete changes; you see the diff and the real checks, then Accept or Reject.

async function codeRequest(kind, instruction = "") {
  interruptSpeech();
  showTab("review");
  const result = await api.code("request", { kind, instruction });
  if (result && !result.ok && result.error) setStatus(`✍ ${result.error}`, "warn");
}

// M0 Step 2: a blocked proposal (it contains a hidden-secret placeholder) → the version that uses process.env.
async function moveToEnv(id) {
  setStatus("🔑 Moving the secret to .env...");
  const result = await api.code("moveToEnv", { id });
  if (result && !result.ok && result.error) setStatus(`🔑 ${result.error}`, "warn");
}

function renderCodeGate(gate) {
  const panel = $("proposal-panel");
  if (!gate) {
    if (panel.dataset.kind === "gate") panel.classList.add("hidden");
    return;
  }
  panel.dataset.kind = "gate";
  panel.replaceChildren(
    h("div", { class: "p-head" }, h("span", {}, `📘 ${gate.file}`)),
    h("p", { class: "p-plan" }, gate.message),
    h("div", { class: "row" },
      h("button", { class: "btn primary", onclick: () => api.code("gate", { answer: "hint" }) }, "💡 Hint first"),
      h("button", { class: "btn", onclick: () => api.code("gate", { answer: "write" }) }, "✍ Write it anyway")),
  );
  panel.classList.remove("hidden");
  showTab("review");
  panel.scrollIntoView({ block: "nearest" }); // a question you have to answer must be on screen
}

const PROPOSAL_STATUS = {
  pending: "waiting for you", applying: "applying in VS Code…", applied: "✓ applied", rejected: "rejected", undone: "undone", stale: "not applied",
  replaced: "replaced",
};

function renderProposal(p) {
  const panel = $("proposal-panel");
  panel.dataset.kind = "proposal";
  const firstTime = ui.proposal?.id !== p.id;
  ui.proposal = p;
  const added = p.files.reduce((s, f) => s + f.stats.added, 0);
  const removed = p.files.reduce((s, f) => s + f.stats.removed, 0);
  const children = [
    h("div", { class: "p-head" },
      h("span", {}, `✍ Proposed change · ${p.files.map((f) => f.label.split("/").pop()).join(", ")} · +${added} −${removed}`),
      h("span", { class: `p-status ${p.status}` }, p.blocked && p.status === "pending" ? "🔑 blocked" : (PROPOSAL_STATUS[p.status] ?? p.status))),
  ];
  // M0 Step 2: a placeholder in the code means it can't be accepted. The safe way out sits right next to the
  // reason, at the top, so it's on screen without scrolling (the first screenshot had it below the diff).
  if (p.blocked && p.status === "pending") {
    children.push(h("div", { class: "p-blocked", id: "p-blocked" },
      h("div", {}, `🔑 ${p.blocked.message}`),
      h("button", { class: "btn primary", id: "btn-move-env", onclick: () => moveToEnv(p.id), title: "Rewrites the code to read the secret with process.env, and adds the name to .env.example. You type the real value into .env yourself." }, "🔑 Move it to .env")));
  }
  if (p.plan) children.push(richP(p.plan, "p-plan"));
  for (const c of p.checks) {
    const line = h("div", { class: `p-check${c.ok ? "" : " bad"}` }, c.label);
    if (c.output) line.title = c.output;
    children.push(line);
  }
  for (const f of p.files) {
    children.push(h("div", { class: "p-file" }, `${f.isNew ? "new file: " : ""}${f.label}`));
    const diff = h("div", { class: "diff" });
    for (const op of f.hunks) {
      if (op.type === "gap") diff.append(h("div", { class: "gap" }, `⋯ ${op.count} unchanged line${op.count === 1 ? "" : "s"} ⋯`));
      else diff.append(h("div", { class: op.type }, `${op.type === "add" ? "+" : op.type === "del" ? "−" : " "} ${op.text}`));
    }
    children.push(diff);
    // Teaching notes (Phase 4.6): the technical name of each important piece, in plain words.
    if (f.notes?.length) children.push(h("ul", { class: "p-notes" }, f.notes.map((n) => richLi(n))));
  }
  if (p.packages?.length) children.push(h("div", { class: "p-extra" }, "📦 Install first (in the project folder): ", h("code", {}, `npm install ${p.packages.join(" ")}`)));
  if (p.run) children.push(richP(`▶ **Try it:** ${p.run}`, "p-extra"));
  const row = h("div", { class: "row" });
  if (p.status === "pending") {
    // A blocked proposal has no Accept at all (not even "anyway"): the code would contain ⟦REDACTED⟧
    // instead of a value. Its way out (🔑 Move it to .env) is in the box at the top.
    if (!p.blocked) row.append(h("button", { class: "btn primary", id: "btn-accept", onclick: () => api.code("accept", { id: p.id }) }, p.ok ? "✓ Accept" : "⚠ Accept anyway"));
    row.append(h("button", { class: "btn", id: "btn-reject", onclick: () => api.code("reject", { id: p.id }) }, "✗ Reject"));
  }
  if (p.canUndo) row.append(h("button", { class: "btn", id: "btn-undo", onclick: () => api.code("undo", { id: p.id }) }, "↶ Undo"));
  if (row.children.length) children.push(row);
  if (p.message) children.push(h("div", { class: "p-message" }, p.message));
  panel.replaceChildren(...children);
  panel.classList.remove("hidden");
  if (firstTime && p.status === "pending") {
    $("review-body").replaceChildren(); // the card already shows the plan and the checks
    panel.scrollIntoView({ block: "nearest" });
  }
}

// Today's use of each AI provider (Phase 4.5; M1 Step 5: one line per provider, from local counts only).
// Tokens the provider REPORTED and tokens Kiritan ESTIMATED (≈, only where nothing was reported) are shown apart.
const shortCount = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function usageParts(u, label) {
  const parts = [plural(u.requests, "request")];
  if (u.reportedTokens || !u.estimatedTokens) parts.push(`${shortCount(u.reportedTokens)} tokens reported by ${label}`);
  if (u.estimatedTokens) parts.push(`≈${shortCount(u.estimatedTokens)} tokens estimated (not reported)`);
  if (u.retries) parts.push(`${u.retries} ${u.retries === 1 ? "retry" : "retries"}`);
  const errors = Object.entries(u.errors ?? {}).map(([reason, n]) => `${n} ${reason}`);
  if (errors.length) parts.push(`errors: ${errors.join(", ")}`);
  return parts;
}

function renderUsage(usage) {
  if (!usage) return;
  const l = usage.local;
  $("local-usage").textContent = `💻 ${l.label} (${l.model}) today: ${usageParts(l, l.label).join(" · ")}${l.available ? "" : " · not running"}`;
  const box = $("cloud-usage");
  const u = usage.cloud;
  box.classList.toggle("hidden", !u);
  if (!u) return;
  const parts = usageParts(u, u.label);
  if (u.requestsLeftToday != null && u.requestsPerDay) parts.push(`${u.requestsLeftToday.toLocaleString()} of ${u.requestsPerDay.toLocaleString()} requests left`);
  if (u.fallbacks) parts.push(`${u.fallbacks} answered on your laptop instead`);
  if (u.notSent) parts.push(`${u.notSent} not sent (a limit was reached)`);
  if (!u.ready) {
    const off = { payment: "off (it asked for payment; Kiritan never pays)", key: "off (check the key)", model: "off (model not offered)" }[u.off];
    parts.push(off ?? (u.pausedForSeconds ? `paused for ${u.pausedForSeconds} s` : "paused"));
  }
  box.textContent = `☁ ${u.label} (${u.model}) today: ${parts.join(" · ")}`;
}

function renderResources({ appMB, loaded, gpu, waiting }) {
  const parts = [`App ${appMB} MB`];
  if (loaded?.length) {
    for (const m of loaded) parts.push(`${m.name} ${m.sizeGB} GB (${m.gpuPercent}% on GPU)`);
  } else {
    parts.push("no AI model in memory");
  }
  if (gpu) parts.push(`VRAM ${(gpu.usedMB / 1024).toFixed(1)}/${(gpu.totalMB / 1024).toFixed(1)} GB · GPU ${gpu.utilization}%`);
  if (waiting) parts.push(`${waiting} waiting`);
  $("pc-load").textContent = `PC load: ${parts.join(" · ")}`;
}

// ---------- Voice + character animation ----------

// Phase 4: speech arrives one sentence at a time ("speak-chunk"). The first sentence plays
// while the next ones are still being made, so she starts talking sooner.
const SPEEDS = [0.8, 1, 1.2, 1.4, 1.6];

function onSpeechChunk({ turn, index, wav, text, full, speed }) {
  const s = ui.speech;
  if (turn < s.minTurn || turn < s.turn) return; // stopped or replaced: ignore late pieces
  if (turn > s.turn) {
    stopVoice(); // a new speech replaces the old one
    Object.assign(ui.speech, { turn, queue: [], played: 0, expected: null, paused: false, full });
    showBubble(full);
    setSpeaking(true);
  }
  s.queue.push({ index, wav, text, speed: speed || 1 });
  s.queue.sort((a, b) => a.index - b.index);
  if (!ui.audio && !s.paused) playNextChunk();
}

function onSpeechDone({ turn, count }) {
  if (turn !== ui.speech.turn || turn < ui.speech.minTurn) return;
  ui.speech.expected = count;
  if (!ui.audio && ui.speech.queue.length === 0) finishSpeech();
}

function playNextChunk() {
  const s = ui.speech;
  const chunk = s.queue.shift();
  if (!chunk) {
    if (s.expected !== null && s.played >= s.expected) finishSpeech();
    return; // otherwise the next sentence is still being made: it plays when it arrives
  }
  const url = URL.createObjectURL(new Blob([chunk.wav], { type: "audio/wav" }));
  const audio = new Audio(url);
  audio.chunkSpeed = chunk.speed;
  audio.playbackRate = ui.speechSpeed / chunk.speed; // if you changed the speed after it was made
  ui.audio = audio;
  try {
    ui.audioContext ??= new AudioContext();
    ui.audioContext.resume();
    const source = ui.audioContext.createMediaElementSource(audio);
    const analyser = ui.audioContext.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    analyser.connect(ui.audioContext.destination);
    animateWithVoice(analyser);
  } catch {
    // If the sound analysis fails, she still talks. She just won't bounce in time.
  }
  audio.onplay = () => setCharacter("talking");
  audio.onended = () => {
    URL.revokeObjectURL(url);
    if (ui.audio !== audio) return;
    ui.audio = null;
    s.played++;
    playNextChunk();
  };
  audio.play().catch((err) => {
    if (ui.audio !== audio) return; // stopped on purpose
    ui.audio = null;
    setSpeaking(false);
    setStatus(`Couldn't play the voice: ${err.message}`, "error");
  });
}

function finishSpeech() {
  ui.audio = null;
  setSpeaking(false);
  if (!ui.working) setCharacter("idle");
  hideBubbleSoon();
}

function pauseSpeech() {
  if (!ui.speaking || ui.speech.paused || !ui.speech.turn) return;
  ui.speech.paused = true;
  ui.audio?.pause();
  if (!ui.working) setCharacter("idle");
  updateSpeechControls();
}

function resumeSpeech() {
  if (!ui.speech.paused) return;
  ui.speech.paused = false;
  if (ui.audio) ui.audio.play().catch(() => {});
  else playNextChunk();
  updateSpeechControls();
}

async function changeSpeed() {
  const next = SPEEDS.find((v) => v > ui.speechSpeed + 0.01) ?? SPEEDS[0];
  ui.speechSpeed = await api.setSpeechSpeed(next);
  if (ui.audio) ui.audio.playbackRate = ui.speechSpeed / (ui.audio.chunkSpeed || 1);
  updateSpeechControls();
}

// ⏸ / ▶ and the speed button next to her bubble (only for VOICEVOX speech).
function updateSpeechControls() {
  const visible = ui.speaking && ui.speech.turn >= ui.speech.minTurn && ui.speech.turn > 0;
  $("speech-controls").classList.toggle("hidden", !visible);
  $("btn-pause").textContent = ui.speech.paused ? "▶" : "⏸";
  $("btn-pause").title = ui.speech.paused ? "Keep talking" : "Pause";
  $("btn-speed").textContent = `${ui.speechSpeed.toFixed(1)}×`;
}

// Reads how loud her voice is, many times per second, and moves her to match.
function animateWithVoice(analyser) {
  cancelAnimationFrame(ui.frame);
  const samples = new Uint8Array(analyser.fftSize);
  const character = $("character");
  const tick = () => {
    analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (const value of samples) {
      const x = (value - 128) / 128;
      sum += x * x;
    }
    const loudness = Math.min(1, Math.sqrt(sum / samples.length) * 5);
    character.style.setProperty("--talk", loudness.toFixed(3));
    if (ui.audio) ui.frame = requestAnimationFrame(tick);
    else character.style.setProperty("--talk", "0");
  };
  ui.frame = requestAnimationFrame(tick);
}

function stopVoice() {
  if (ui.audio) {
    const audio = ui.audio;
    ui.audio = null;
    audio.pause();
  }
  // Pieces of this speech that are still on their way are ignored when they arrive.
  ui.speech.minTurn = Math.max(ui.speech.minTurn, ui.speech.turn + 1);
  ui.speech.queue = [];
  ui.speech.paused = false;
  cancelAnimationFrame(ui.frame);
  $("character").style.setProperty("--talk", "0");
  setSpeaking(false);
  if (!ui.working) setCharacter("idle");
}

function setCharacter(mode) {
  const character = $("character");
  character.classList.remove("thinking", "talking", "talking-simple");
  if (mode !== "idle") character.classList.add(mode);
}

function setPortrait(dataUrl) {
  const img = $("portrait");
  img.src = dataUrl;
  img.classList.remove("hidden");
  $("placeholder").classList.add("hidden");
}

function showBubble(text, hideAfterMs = 0) {
  const bubble = $("bubble");
  bubble.textContent = String(text).replace(/[*_`]/g, ""); // no Markdown symbols in her speech bubble
  bubble.classList.remove("hidden");
  clearTimeout(ui.bubbleTimer);
  if (hideAfterMs) ui.bubbleTimer = setTimeout(hideBubble, hideAfterMs);
}

function hideBubbleSoon() {
  clearTimeout(ui.bubbleTimer);
  ui.bubbleTimer = setTimeout(hideBubble, 6000);
}

function hideBubble() {
  $("bubble").classList.add("hidden");
}

// ---------- Stop ----------

function setWorking(on) {
  ui.working = on;
  updateStopButton();
}

function setSpeaking(on) {
  ui.speaking = on;
  updateStopButton();
  updateSpeechControls();
}

function updateStopButton() {
  $("btn-stop").classList.toggle("hidden", !(ui.working || ui.speaking));
}

function stopEverything() {
  stopVoice();
  api.stop();
}

// ---------- Buttons, tabs and window behavior ----------

function setupButtons() {
  $("btn-close").onclick = () => api.quit();
  $("btn-collapse").onclick = toggleCollapsed;
  $("character").onclick = (event) => {
    if (!event.target.classList.contains("drag-handle")) toggleCollapsed();
  };
  $("bubble").onclick = () => {
    api.stopTalking();
    stopVoice();
    hideBubble();
  };
  $("btn-stop").onclick = stopEverything;
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") stopEverything();
  });
  $("btn-look").onclick = () => api.look();
  $("btn-explain-problem").onclick = () => api.explainProblem();
  $("btn-tests").onclick = () => act("runTests");
  document.querySelectorAll("#mode-bar button").forEach((button) => {
    button.onclick = () => {
      showTab("review");
      act("setMode", { mode: button.dataset.mode });
    };
  });
  $("btn-review").onclick = () => api.review();
  $("btn-full").onclick = () => api.fullReview();
  $("btn-review-mode").onclick = async () => applyStatus(await api.toggleReviewMode());
  $("btn-mode").onclick = async () => applyStatus(await api.toggleMode());
  $("btn-watch").onclick = async () => applyStatus(await api.toggleWatch());
  $("btn-lang").onclick = async () => applyStatus(await api.toggleLanguage());
  $("btn-voice").onclick = async () => setVoiceButton(await api.toggleVoice());
  $("ask-form").onsubmit = async (event) => {
    event.preventDefault();
    const input = $("ask-input");
    const question = input.value.trim();
    if (!question) return;
    interruptSpeech(); // a new question means the old answer can stop talking
    const general = generalOn();
    // M1 Step 3: the line under the box shows the EXACT decision for this question before it's sent.
    // M1 Step 4: and that shown decision is the upper limit: ☁ only if ☁ was shown (no answer → local).
    const shown = general ? await updateDestination(question) : null;
    api.ask(question, { general, allowCloud: shown?.cloud === true });
    input.value = "";
    if (general) setGeneral(false); // a per-question choice: off again after sending
    else updateDestination();
  };
  $("btn-general").onclick = () => setGeneral(!generalOn());
  $("ask-input").addEventListener("input", () => {
    clearTimeout(ui.previewTimer);
    ui.previewTimer = setTimeout(() => updateDestination(), 200);
  });
  $("btn-mic").onclick = toggleRecording;
  // Code with me (Phase 4.5)
  $("btn-code").onclick = () => {
    const open = $("code-row").classList.toggle("hidden") === false;
    $("btn-code").classList.toggle("on", open);
    try { localStorage.setItem("codeRow", open ? "1" : "0"); } catch { /* not important */ }
  };
  try {
    if (localStorage.getItem("codeRow") === "1") $("btn-code").click();
  } catch { /* not important */ }
  $("btn-code-fix").onclick = () => codeRequest("fix");
  $("btn-code-tests").onclick = () => codeRequest("tests");
  $("btn-code-write").onclick = () => {
    const input = $("ask-input");
    codeRequest("write", input.value.trim());
    input.value = "";
  };
  // Phase 4.6: plan a project from what you typed, and the Git coach
  $("btn-plan").onclick = async () => {
    const input = $("ask-input");
    interruptSpeech();
    showTab("review");
    const result = await api.plan("plan", { goal: input.value.trim() });
    if (result?.ok) input.value = "";
    else if (result?.error) setStatus(`🏗 ${result.error}`, "warn");
  };
  $("btn-git").onclick = () => { interruptSpeech(); api.gitCoach(); };
  // Her pause/speed buttons sit next to the bubble; clicking them must not also "click the bubble".
  $("btn-pause").onclick = (event) => { event.stopPropagation(); ui.speech.paused ? resumeSpeech() : pauseSpeech(); };
  $("btn-speed").onclick = (event) => { event.stopPropagation(); changeSpeed(); };
}

function interruptSpeech() {
  if (!ui.speaking) return;
  api.stopTalking();
  stopVoice();
}

// ---------- Voice input (Phase 4): talk instead of typing ----------
// 🎤 (or Ctrl+Alt+Space) starts recording; press again to stop. The recording is turned into a
// small 16 kHz WAV here, sent to the main process, written down OFFLINE, and deleted right away.

function setVoiceInput(info) {
  ui.voiceInput = { ...ui.voiceInput, ...info };
  const mic = $("btn-mic");
  const { engine, checking, hotkey } = ui.voiceInput;
  mic.disabled = !engine && !checking;
  const keys = hotkey ? ` (or ${hotkey.replace("Control", "Ctrl")})` : "";
  mic.title = engine
    ? `Talk to ${ui.status?.characterName ?? "Kiritan"}: click${keys}, speak, then click again. Works offline (${engine === "whisper" ? "Whisper" : "Windows recognizer"}).`
    : checking ? "Checking for a speech recognizer..." : "Voice input needs Windows' English speech recognizer (Settings → Time & language → Speech).";
}

async function toggleRecording() {
  if (ui.recording) return stopRecording();
  if (!ui.voiceInput.engine) {
    setStatus(ui.voiceInput.checking ? "🎤 Still getting voice input ready..." : $("btn-mic").title, "warn");
    return;
  }
  interruptSpeech(); // so the mic doesn't hear her own voice
  let stream;
  try {
    // Raw audio on purpose: Chromium's echo cancelling / noise removal / auto volume made clear speech
    // unrecognizable in our tests (the Windows recognizer heard nothing). She's silent while you talk anyway.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (err) {
    setStatus(`🎤 Couldn't use the microphone: ${err.message}`, "error");
    return;
  }
  const recorder = new MediaRecorder(stream);
  const pieces = [];
  recorder.ondataavailable = (event) => { if (event.data.size) pieces.push(event.data); };
  const recording = { recorder, stream, pieces, startedAt: Date.now(), timer: null };
  recording.timer = setTimeout(stopRecording, (ui.voiceInput.maxSeconds || 15) * 1000);
  recorder.onstop = () => finishRecording(recording);
  ui.recording = recording;
  recorder.start();
  setMicState("listening");
  const keys = ui.voiceInput.hotkey ? ` or ${ui.voiceInput.hotkey.replace("Control", "Ctrl")}` : "";
  setStatus(`🎤 Listening... click 🎤${keys} when you're done.`, "warn");
}

function stopRecording() {
  const recording = ui.recording;
  if (!recording) return;
  clearTimeout(recording.timer);
  if (recording.recorder.state !== "inactive") recording.recorder.stop();
}

async function finishRecording(recording) {
  recording.stream.getTracks().forEach((track) => track.stop()); // the mic light goes off
  ui.recording = null;
  const ms = Date.now() - recording.startedAt;
  if (ms < 400) {
    setMicState("idle");
    setStatus("🎤 That was too short. Click 🎤, say your question, then click again.", "warn");
    return;
  }
  setMicState("working");
  setStatus("🎤 Writing down what you said...", "dim");
  try {
    const wav = await toWav16k(new Blob(recording.pieces, { type: recording.recorder.mimeType }));
    const result = await api.voiceInput(wav);
    if (result.error) setStatus(`🎤 ${result.error}`, "warn");
    else if (result.command) setStatus(`🎤 “${result.text}” → ${result.command}`, "ok");
    else setStatus(`🎤 You said: “${result.text}”`, "ok");
  } catch (err) {
    setStatus(`🎤 Voice input failed: ${err.message}`, "error");
  } finally {
    setMicState("idle");
  }
}

function setMicState(state) {
  const mic = $("btn-mic");
  mic.classList.toggle("recording", state === "listening");
  mic.classList.toggle("working", state === "working");
  mic.textContent = state === "listening" ? "⏺" : state === "working" ? "…" : "🎤";
}

// The recorder gives compressed audio. Speech recognizers want plain 16 kHz mono 16-bit WAV.
async function toWav16k(blob) {
  ui.audioContext ??= new AudioContext();
  const decoded = await ui.audioContext.decodeAudioData(await blob.arrayBuffer());
  const rate = 16000;
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const samples = (await offline.startRendering()).getChannelData(0);
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset, s) => [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE");
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}

// ---------- M1 Step 3: "general question, no code" and where the next question goes ----------
// Off by default, and off again after each question. The line under the ask box always shows the destination,
// decided in the main process by the same privacy rules as sending (nothing is sent by a preview).
function generalOn() {
  return $("btn-general").classList.contains("on");
}

function setGeneral(on) {
  const button = $("btn-general");
  button.classList.toggle("on", on);
  button.setAttribute("aria-pressed", on ? "true" : "false");
  $("ask-input").placeholder = on ? "General question, no code (may go to Groq)..." : `Ask ${ui.status?.characterName ?? "Kiritan"} anything...`;
  updateDestination();
}

async function updateDestination(question = $("ask-input").value) {
  const seq = (ui.previewSeq = (ui.previewSeq ?? 0) + 1);
  try {
    const d = await api.previewRoute(question, { general: generalOn() });
    if (!d || seq !== ui.previewSeq) return d ?? null; // a newer preview is already on its way
    const line = $("ask-destination");
    line.textContent = d.text;
    line.classList.toggle("cloud", Boolean(d.cloud));
    line.dataset.provider = d.provider ?? "";
    line.dataset.reason = d.reason ?? "";
    return d;
  } catch {
    return null; // keep the last line; the caller treats "no answer" as local
  }
}

function applyStatus(status) {
  if (!status) return;
  ui.status = status;
  updateDestination(); // Groq may have been paused or switched off
  const senior = status.mode === "senior";
  const mode = $("btn-mode");
  mode.textContent = senior ? "★ Senior" : "⚡ Everyday";
  mode.classList.toggle("on", senior);
  mode.title = status.brain?.cloud
    ? `Your code is answered on this laptop (${status.seniorInstalled && senior ? status.seniorModel : status.everydayModel}). Groq (${status.brain.model}) only answers general questions you mark "no code"; Senior mode makes it think harder.`
    : status.seniorInstalled
      ? "Everyday mode is fast. Senior mode thinks harder."
      : `Senior mode needs ${status.seniorModel}. Install it with: ollama pull ${status.seniorModel}`;
  const engineering = status.reviewMode === "engineering";
  const reviewMode = $("btn-review-mode");
  reviewMode.textContent = engineering ? "🛠 Engineering" : "📘 Learning";
  reviewMode.classList.toggle("on", engineering);
  const watch = $("btn-watch");
  watch.textContent = `📺 Watch: ${status.screenWatch ? "on" : "off"}`;
  watch.classList.toggle("on", status.screenWatch);
  $("btn-lang").textContent = status.language === "japanese" ? "JP" : "EN";
  $("char-name").textContent = status.characterName;
  if (!generalOn()) $("ask-input").placeholder = `Ask ${status.characterName} anything...`;
}

function setVoiceButton(on) {
  const button = $("btn-voice");
  button.textContent = on ? "🔊" : "🔇";
  button.classList.toggle("off", !on);
}

function setStatus(message, level = "dim") {
  const status = $("status");
  status.textContent = message;
  status.className = `status-text ${level}`;
  status.title = message;
}

function setupTabs() {
  document.querySelectorAll(".tabs button").forEach((button) => {
    button.onclick = () => showTab(button.dataset.tab);
  });
}

function showTab(name) {
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === `tab-${name}`));
  if (name === "code") {
    $("code-dot").classList.add("hidden");
    $("code-view").querySelector(".hl")?.scrollIntoView({ block: "center" });
  }
}

function toggleCollapsed() {
  const collapsed = document.body.classList.toggle("collapsed");
  try { localStorage.setItem("collapsed", collapsed ? "1" : "0"); } catch { /* not important */ }
}

function restoreCollapsed() {
  try {
    if (localStorage.getItem("collapsed") === "1") document.body.classList.add("collapsed");
  } catch { /* not important */ }
}

// Clicks on the see-through parts of the window go to the app behind it.
function setupClickThrough() {
  let ignoring = false;
  const set = (value) => {
    if (value === ignoring) return;
    ignoring = value;
    api.setClickThrough(value);
  };
  window.addEventListener("mousemove", (event) => {
    const t = event.target;
    set(t === document.documentElement || t === document.body || t.id === "app" || t.id === "character-area");
  });
  document.addEventListener("mouseleave", () => set(false));
}

// ---------- Phase 3: Teach / Pair / Debug modes, hint ladder, tests ----------
// Everything below is drawn from the Teacher's snapshot (teaching.js). Buttons call act(action),
// the Teacher updates its state, and the new snapshot is drawn again.

function act(action, payload = {}) {
  return api.teach(action, payload).then(renderTeaching);
}

// A tiny element builder: h("button", { class: "btn", onclick }, "Text").
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  return node;
}

// A teaching note "term: meaning" with the term in bold.
function richLi(text) {
  const li = h("li");
  const m = String(text).match(/^`?([^:`]{1,60})`?:\s*(.+)$/);
  if (m) {
    li.append(h("strong", {}, m[1]), ": ");
    appendInline(li, m[2]);
  } else appendInline(li, String(text));
  return li;
}

function richP(text, className = "") {
  const p = h("p", { class: className });
  appendInline(p, String(text ?? ""));
  return p;
}

function richBlock(text) {
  const box = h("div");
  renderRichText(box, String(text ?? ""));
  return box;
}

function renderTeaching(snapshot) {
  if (!snapshot) return;
  ui.teaching = snapshot;
  document.querySelectorAll("#mode-bar button").forEach((b) => b.classList.toggle("active", b.dataset.mode === snapshot.mode));
  renderConceptChips(snapshot.concepts ?? []);
  const panel = $("mode-panel");
  panel.replaceChildren();
  const build = { teach: teachPanel, pair: pairPanel, debug: debugPanel }[snapshot.mode];
  if (build) {
    panel.append(...[build(snapshot)].flat());
    panel.classList.remove("hidden");
  } else {
    panel.classList.add("hidden");
  }
  renderHintPanel(snapshot.problem);
}

function renderConceptChips(concepts) {
  const box = $("concept-chips");
  box.replaceChildren();
  if (!concepts.length) {
    box.classList.add("hidden");
    return;
  }
  box.append(h("span", { class: "label" }, "Your code uses:"));
  const shown = concepts.slice(0, 6);
  for (const c of shown) {
    box.append(h("button", {
      class: c.hasCard ? "concept-chip" : "concept-chip nocard",
      title: c.hasCard ? `Learn ${c.name} (lines ${c.lines.slice(0, 5).join(", ")})` : `${c.name}: lesson coming in a later stage`,
      onclick: c.hasCard ? () => act("startTeach", { conceptId: c.id }) : null,
    }, c.name.replace(/\s*\(.*\)$/, ""))); // short names: "Loops", not "Loops (for, for...of)"
  }
  if (concepts.length > shown.length) {
    box.append(h("span", { class: "label", title: concepts.slice(6).map((c) => c.name).join(", ") }, `+${concepts.length - shown.length}`));
  }
  box.classList.remove("hidden");
}

// ----- Teach -----

function teachPanel(snapshot) {
  const t = snapshot.teach;
  if (!t) {
    return [
      h("div", { class: "panel-title" }, "🎓 Teach mode"),
      richP("Pick a concept from **Your code uses** above, or type **teach me** and a topic in the Ask box (for example: teach me loops)."),
    ];
  }
  const nodes = [
    h("div", { class: "dots" }, t.steps.map((_, i) => h("span", { class: i + 1 < t.step ? "done" : i + 1 === t.step ? "now" : "" }))),
    h("div", { class: "panel-title" }, `🎓 ${t.name} · Step ${t.step} of ${t.total}: ${t.title}`),
  ];
  if (t.step === 4) {
    nodes.push(h("pre", { class: "code-block" }, t.code), h("div", { class: "panel-sub" }, "It prints:"), h("pre", { class: "code-block" }, t.output));
  } else if (t.step === 5 && t.connect?.status === "working") {
    nodes.push(h("p", { class: "muted" }, "Kiritan is looking at how your code uses it..."));
  } else if (t.step === 5 && t.connect?.status === "idle") {
    nodes.push(h("p", { class: "muted" }, "Press Next again to see it in your code."));
  } else if (t.step === 8 && t.quiz) {
    nodes.push(quizBlock(t.quiz));
  } else if (t.text) {
    nodes.push(t.step === 5 ? richBlock(t.text) : richP(t.text));
  }
  if (t.task) nodes.push(richP(t.task, "task"));
  if (t.step === 7) {
    nodes.push(h("div", { class: "row" },
      h("button", { class: "btn primary", disabled: !t.canReview, onclick: () => act("teachReviewAttempt") }, "Review my attempt"),
      t.reviewed ? h("span", { class: "muted" }, "✓ Reviewed. Read it below, then press Next.") : null));
  }
  nodes.push(h("div", { class: "row" },
    h("button", { class: "btn", disabled: !t.canBack, onclick: () => act("teachBack") }, "← Back"),
    t.canNext ? h("button", { class: "btn primary", onclick: () => act("teachNext") }, "Next →") : null,
    t.canFinish ? h("button", { class: "btn primary", onclick: () => act("finishTeach") }, "Finish ✓") : null,
    h("button", { class: "btn ghost", onclick: () => act("finishTeach") }, "End")));
  return nodes;
}

function quizBlock(q) {
  const box = h("div", {}, richP(q.question));
  if (q.code) box.append(h("pre", { class: "code-block" }, q.code));
  box.append(h("div", { class: "choices" }, q.choices.map((choice, i) => {
    let cls = "choice";
    if (q.answered && i === q.answer) cls += " right";
    else if (q.answered && i === q.choice) cls += " wrong";
    return h("button", { class: cls, disabled: q.answered, onclick: () => act("answerQuiz", { choice: i }) }, choice);
  })));
  if (q.answered) {
    box.append(h("div", { class: `feedback ${q.correct ? "good" : "bad"}` }, `${q.correct ? "✓ Correct! " : "✗ Not quite. "}${q.explain}`));
    box.append(h("div", { class: "row" }, h("button", { class: "btn", onclick: () => act("anotherQuestion") }, "Another question")));
  }
  return box;
}

// ----- Pair -----

function pairPanel(snapshot) {
  const p = snapshot.pair;
  if (!p) {
    const input = h("input", { id: "pair-goal", placeholder: "What do you want to build? (e.g. a function that finds the biggest number)", maxlength: "300" });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") act("startPair", { goal: input.value }); });
    return [
      h("div", { class: "panel-title" }, "🤝 Pair mode"),
      richP("Kiritan plans small steps, **you** write each one, she checks it, and **you** decide when to move on. In an exercise file, the lesson's own steps and tests are used."),
      input,
      h("div", { class: "row" }, h("button", { class: "btn primary", onclick: () => act("startPair", { goal: $("pair-goal").value }) }, "Start pairing")),
    ];
  }
  const nodes = [h("div", { class: "panel-title" }, `🤝 ${p.goal}`)];
  if (p.fileLabel) nodes.push(h("div", { class: "panel-sub" }, `File: ${p.fileLabel}${p.exerciseId ? " · steps and tests come from the lesson" : ""}`));
  if (p.plan?.status === "working") nodes.push(h("p", { class: "muted" }, "Kiritan is planning the steps..."));
  if (p.plan?.status === "failed") nodes.push(h("p", { class: "muted" }, "The plan didn't finish. End the session and try again."));
  if (p.steps.length) {
    nodes.push(h("ul", { class: "steps-list" }, p.steps.map((s, i) => h("li", { class: s.status }, `${s.status === "done" ? "✓" : s.status === "doing" ? "▶" : "○"} ${i + 1}. ${s.text}`))));
  }
  if (p.projectPlan) {
    // A planned project (🏗): the file tree and database stay one click away while you build.
    nodes.push(h("details", { class: "plan-details" }, h("summary", {}, `📁 File tree (${p.projectPlan.paths.length} files)`), h("pre", { class: "tree" }, p.projectPlan.tree)));
    if (p.projectPlan.sql) nodes.push(h("details", { class: "plan-details" }, h("summary", {}, "🗄 Database (PostgreSQL)"), h("pre", { class: "tree" }, p.projectPlan.sql)));
  }
  if (p.plan?.firstStep && p.current === 0 && !p.feedback) nodes.push(richP(`**Step 1 hint:** ${p.plan.firstStep}`, "task"));
  if (p.feedback?.status === "working") nodes.push(h("p", { class: "muted" }, "Checking this step..."));
  if (p.feedback?.status === "done") {
    const good = p.feedback.verdict === "yes";
    nodes.push(h("div", { class: `feedback ${p.feedback.proven ? "good" : good ? "info" : "bad"}` },
      p.feedback.proven ? "" : `Kiritan thinks this step is done: ${p.feedback.verdict ?? "not sure"} (her opinion; you decide).\n`, richBlock(p.feedback.text)));
  }
  if (!p.finished && p.steps.length) {
    nodes.push(h("div", { class: "row" },
      h("button", { class: "btn primary", onclick: () => act("pairCheck") }, "Check my step"),
      p.projectPlan
        ? h("button", { class: "btn primary", id: "btn-build-step", onclick: () => act("writeStep"), title: "Kiritan writes this step's files (with teaching notes) as a proposal you accept or reject" }, "🏗 Build this step")
        : h("button", { class: "btn", onclick: () => act("writeStep"), title: "Kiritan writes this step as a proposal you accept or reject (in lessons/ she asks first)" }, "✍ Write this step"),
      h("button", { class: "btn", onclick: () => act("pairNext") }, "Next step →"),
      h("button", { class: "btn ghost", onclick: () => act("endPair") }, "End")));
  }
  if (p.finished) {
    nodes.push(richP("**All steps done!** Now think like a QA engineer: how would you test it? Which inputs could break it?"));
    if (!p.testPlan) {
      nodes.push(h("textarea", { id: "pair-plan", placeholder: "My test plan: try [3, 9, 2], an empty list, only negative numbers..." }));
      nodes.push(h("div", { class: "row" }, h("button", { class: "btn primary", onclick: () => act("pairSubmitTestPlan", { plan: $("pair-plan").value }) }, "Send my test plan")));
    } else if (p.testFeedback?.status === "working") {
      nodes.push(h("p", { class: "muted" }, "Kiritan is reading your test plan..."));
    } else if (p.testFeedback?.status === "done") {
      nodes.push(h("div", { class: "feedback info" }, richBlock(p.testFeedback.text)));
    }
    nodes.push(h("div", { class: "row" }, h("button", { class: "btn", onclick: () => act("endPair") }, "Finish session")));
  }
  return nodes;
}

// ----- Debug -----

function debugPanel(snapshot) {
  const d = snapshot.debug;
  if (!d) {
    return [
      h("div", { class: "panel-title" }, "🐞 Debug mode"),
      richP("Start from a **real** error: Kiritan runs your file (or uses your last failed terminal command or VS Code's error list), then you read the error, understand it, fix it, and she runs it again to check."),
      h("div", { class: "row" }, h("button", { class: "btn primary", onclick: () => act("startDebug") }, "Start debugging")),
    ];
  }
  const nodes = [
    h("div", { class: "dots" }, d.titles.map((_, i) => h("span", { class: i + 1 < d.step ? "done" : i + 1 === d.step ? "now" : "" }))),
    h("div", { class: "panel-title" }, `🐞 Step ${d.step} of ${d.total}: ${d.titles[d.step - 1]}`),
    h("div", { class: "error-box" }, `${d.error.type}: ${d.error.message}${d.error.file ? `\n${d.error.file}${d.error.line ? `:${d.error.line}` : ""}` : ""}${d.lineText ? `\n→ ${d.lineText}` : ""}`),
  ];
  if (d.note) nodes.push(h("div", { class: `feedback ${d.verified ? "good" : "info"}` }, d.note));
  if (d.step === 1) {
    if (d.askType) {
      nodes.push(richP("**What type of error is it?**"));
      nodes.push(h("div", { class: "row" }, d.typeChoices.map((type) => h("button", { class: `btn${d.answers.type?.value === type ? (d.answers.type.correct ? " primary" : "") : ""}`, onclick: () => act("debugAnswer", { kind: "type", value: type }) }, type))));
      if (d.answers.type) nodes.push(h("div", { class: `feedback ${d.answers.type.correct ? "good" : "bad"}` }, d.answers.type.feedback));
    }
    if (d.askLine) {
      const input = h("input", { id: "debug-line", class: "small", type: "number", min: "1", value: d.answers.line?.value ?? "" });
      nodes.push(richP("**Which line should you look at?**"));
      nodes.push(h("div", { class: "row" }, input, h("button", { class: "btn", onclick: () => act("debugAnswer", { kind: "line", value: $("debug-line").value }) }, "Check")));
      if (d.answers.line) nodes.push(h("div", { class: `feedback ${d.answers.line.correct ? "good" : "bad"}` }, d.answers.line.feedback));
    }
  }
  if (d.step === 2) {
    if (d.pattern) nodes.push(richP(`**What it means here:** ${d.pattern}`));
    if (d.card) {
      nodes.push(richP(`**${d.error.type}:** ${d.card.meaning}`));
      nodes.push(richP("**Common causes:**"), h("ul", {}, d.card.causes.map((c) => h("li", {}, c))));
      nodes.push(richP("**How to find it:**"), h("ul", {}, d.card.howToFind.map((c) => h("li", {}, c))));
    }
    if (d.codeNote) nodes.push(richP(d.codeNote, "task"));
  }
  if (d.step === 3) nodes.push(richP("Look at the line and think about the cause **before** changing anything. Stuck? Use **💡 More help** below: it starts with a question, not the answer."));
  if (d.step === 4) {
    nodes.push(richP("Change your code and **save**. I'll run it again automatically, and it only counts as fixed if it really runs."));
    nodes.push(h("div", { class: "row" }, h("button", { class: "btn", onclick: () => act("debugRecheck") }, "Run it again now")));
  }
  if (d.step === 5) {
    nodes.push(richP("**Remember it:** what will you check first the next time you see this error?"));
    nodes.push(h("textarea", { id: "debug-reflect", placeholder: "Next time I'll read the error type and the line number first..." }));
    nodes.push(h("div", { class: "row" }, h("button", { class: "btn primary", onclick: () => act("debugReflect", { text: $("debug-reflect").value }) }, "Save and finish")));
  }
  if (d.step < 5) {
    nodes.push(h("div", { class: "row" },
      h("button", { class: "btn", disabled: d.step <= 1, onclick: () => act("debugBack") }, "← Back"),
      h("button", { class: "btn primary", disabled: !d.canNext, title: d.step === 4 && !d.verified ? "It must really run first" : "", onclick: () => act("debugNext") }, "Next →"),
      h("button", { class: "btn ghost", onclick: () => act("endDebug") }, "End")));
  }
  return nodes;
}

// ----- Hint ladder -----

function renderHintPanel(problem) {
  const panel = $("hint-panel");
  panel.replaceChildren();
  if (!problem) {
    panel.classList.add("hidden");
    return;
  }
  const title = h("div", { class: "panel-title" }, "💡 Stuck on: ");
  appendInline(title, problem.title); // `print(a);` shows as code, not with raw backticks
  panel.append(title);
  panel.append(h("div", { class: "pips" }, [1, 2, 3, 4, 5].map((n) => h("span", { class: n <= problem.level ? "on" : "", title: ["A guiding question", "The concept", "Pseudocode", "Code with blanks", "Full solution"][n - 1] }, ["Question", "Concept", "Steps", "Blanks", "Solution"][n - 1]))));
  for (const hint of problem.hints) {
    const box = h("div", { class: "hint" }, h("div", { class: "meta" }, `Level ${hint.level} · ${hint.levelName} · ${hint.source === "curated" ? "hand-written" : "AI, filtered to this level"}`), richBlock(hint.text));
    if (hint.check) box.append(h("div", { class: "check" }, hint.check));
    if (hint.notes?.length) box.append(h("div", { class: "meta" }, `🛡 ${hint.notes.join(" ")}`));
    panel.append(box);
  }
  if (problem.working) panel.append(h("p", { class: "muted" }, "Thinking of the next hint..."));
  if (problem.needsConfirm) {
    panel.append(h("div", { class: "feedback bad" }, "You haven't tried a change yet. Trying first is how you really learn it. Show the full solution anyway?"));
    panel.append(h("div", { class: "row" },
      h("button", { class: "btn", onclick: () => act("showSolution", { confirmed: true }) }, "Yes, show it"),
      h("button", { class: "btn primary", onclick: () => act("cancelSolution") }, "I'll try first")));
  } else if (!problem.working && problem.level < 5) {
    panel.append(h("div", { class: "row" },
      problem.nextLevel ? h("button", { class: "btn primary", onclick: () => act("moreHelp") }, `💡 More help (level ${problem.nextLevel}: ${problem.nextLevelName.toLowerCase()})`) : null,
      h("button", { class: "btn ghost", onclick: () => act("showSolution") }, "Show solution"),
      h("span", { class: "muted" }, problem.attempts ? `${problem.attempts} attempt(s)` : "")));
  }
  panel.classList.remove("hidden");
}

// ----- Tests -----

function renderTests({ file, title, result }) {
  const panel = $("tests-panel");
  panel.replaceChildren();
  if (!result) {
    panel.classList.add("hidden");
    return;
  }
  const allPass = result.ran && result.failed === 0;
  panel.className = `tests-panel ${allPass ? "allpass" : "fails"}`;
  const details = h("details", { open: !allPass },
    h("summary", {}, result.ran ? `🧪 ${title}: ${result.passed}/${result.total} tests passing${result.unsaved ? " (unsaved changes)" : ""}${result.sandboxed ? " · reported by the sandboxed run" : ""}` : `🧪 Tests couldn't run: ${result.error}`));
  for (const t of result.tests ?? []) {
    details.append(h("div", { class: `test-row ${t.ok ? "ok" : "bad"}` }, `${t.ok ? "✓" : "✗"} ${t.name}`, t.ok ? null : h("span", { class: "msg" }, t.message)));
  }
  panel.append(details);
  panel.title = file;
}
