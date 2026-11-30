// Kiritan for VS Code: tells your local Kiritan mentor what you're working on.
// It talks ONLY to Kiritan on your own computer (127.0.0.1). Nothing goes to the internet.
//
// What it shares, and when:
//   - The open file, your selection, cursor line and VS Code's problems: after you stop typing
//     for a moment (2 s by default), and only if something changed. Never every keystroke.
//   - The output of coding commands (node, npm, python...) you run in VS Code's terminal.
//   - Never: secret files (.env, keys, credentials), untitled files, or other commands.
// Every share is written to the "Kiritan" output panel, so you can always see what was sent.
//
// Code with me (v0.3.0): Kiritan can PROPOSE code changes. You see a before/after diff and press
// Accept or Reject. Only this extension edits files, only after you accept, inside your workspace,
// as one edit you can undo with Ctrl+Z. Proposals arrive on a waiting request (GET /events).
//
// Protocol 2 (v0.5.0, M2 Step 2): each VS Code window has its own random session id (a new one after a reload) and
// numbers its messages, so Kiritan can tell windows apart and ignore old or repeated messages. The window also says
// when it gains or loses focus (Kiritan uses the window you were in last), and it says so when the active file
// becomes one that isn't shared (a secret file, an untitled file), when no editor is open, when the file was
// deleted, and when you pause sharing. Then Kiritan forgets the previous file instead of using it.
"use strict";

const vscode = require("vscode");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const lib = require("./lib");

// Normally ~/.code-hero/bridge.json. Only a dedicated test VS Code instance sets KIRITAN_BRIDGE_FILE (lib.bridgeFilePath).
const BRIDGE_FILE = lib.bridgeFilePath(process.env, os.homedir());
const VERSION = require("./package.json").version;

let output;
let statusItem;
let connected = false;
let lastSentHash = "";
let sendTimer = null;
let bridgeCache = { mtimeMs: 0, info: null };
const terminalRuns = new Map(); // shell execution -> what it printed so far
let eventSeq = -1;               // the last Kiritan event we handled (-1 = start from now)
let polling = false;
const proposals = new Map();     // id -> proposal from Kiritan (for the diff view and Accept)
const PROPOSAL_SCHEME = "kiritan-proposal";
const liveMarks = new Map();     // file -> [{ line, label, level, at }] (live comments, v0.4.0)
let liveInfo;                    // decoration styles, created in activate()
let liveWarn;
let session = null;              // protocol 2: this window's random session id (made in activate)
let channel = null;              // protocol 2: numbers state messages and sends them one at a time

// ---------- Start ----------

function activate(context) {
  session = lib.newSessionId();
  channel = lib.createStateChannel({ session, send: (route, body) => request("POST", route, body) });
  output = vscode.window.createOutputChannel("Kiritan");
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusItem.command = "kiritan.menu";
  statusItem.show();
  updateStatus();
  log(`Kiritan extension ${VERSION} started. It looks for Kiritan at ${BRIDGE_FILE}.`);

  context.subscriptions.push(
    output,
    statusItem,
    vscode.commands.registerCommand("kiritan.menu", showMenu),
    vscode.commands.registerCommand("kiritan.askAboutSelection", askAboutSelection),
    vscode.commands.registerCommand("kiritan.explainFunction", explainFunction),
    vscode.commands.registerCommand("kiritan.teachCode", teachCode),
    vscode.commands.registerCommand("kiritan.reviewFile", () => reviewFile("review")),
    vscode.commands.registerCommand("kiritan.fullReview", () => reviewFile("full-review")),
    vscode.commands.registerCommand("kiritan.startGuidedSession", startGuidedSession),
    vscode.commands.registerCommand("kiritan.toggleSharing", toggleSharing),
    // Code with me
    vscode.commands.registerCommand("kiritan.fixThis", () => codeCommand("fix")),
    vscode.commands.registerCommand("kiritan.writeThis", writeThis),
    vscode.commands.registerCommand("kiritan.writeTests", () => codeCommand("write-tests")),
    // v0.4.0: plan a project, the Git coach, live comments
    vscode.commands.registerCommand("kiritan.planProject", planProject),
    vscode.commands.registerCommand("kiritan.commitCoach", () => sendCommand("git-coach", {})),
    vscode.window.onDidChangeVisibleTextEditors(() => applyLive()),
    vscode.languages.registerCodeActionsProvider(
      ["javascript", "javascriptreact", "typescript", "typescriptreact", "python", "php", "html", "css"].map((language) => ({ scheme: "file", language })),
      { provideCodeActions },
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
    ),
    vscode.workspace.registerTextDocumentContentProvider(PROPOSAL_SCHEME, {
      provideTextDocumentContent: (uri) => {
        const [id, index] = uri.query.split("&").map((part) => Number(part.split("=")[1]));
        const file = proposals.get(id)?.files[index];
        return uri.path.endsWith(".before") ? "" : file?.after ?? "";
      },
    }),
    vscode.window.onDidChangeActiveTextEditor(() => scheduleContext(300)),
    vscode.window.onDidChangeTextEditorSelection((e) => { if (e.textEditor === vscode.window.activeTextEditor) scheduleContext(); }),
    vscode.workspace.onDidChangeTextDocument((e) => { if (e.document === vscode.window.activeTextEditor?.document) scheduleContext(); }),
    vscode.languages.onDidChangeDiagnostics((e) => {
      const active = vscode.window.activeTextEditor?.document.uri.toString();
      if (active && e.uris.some((uri) => uri.toString() === active)) scheduleContext();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("kiritan")) updateStatus(); }),
    // Protocol 2: focus changes, and files deleted or renamed (the active file may be gone), or other folders opened.
    vscode.window.onDidChangeWindowState((state) => sendFocus(state.focused)),
    vscode.workspace.onDidDeleteFiles(() => scheduleContext(0)),
    vscode.workspace.onDidRenameFiles(() => scheduleContext(0)),
    vscode.workspace.onDidChangeWorkspaceFolders(() => scheduleContext(0)),
  );

  // Terminal output needs VS Code's shell integration (on by default for PowerShell and bash).
  if (vscode.window.onDidStartTerminalShellExecution) {
    context.subscriptions.push(
      vscode.window.onDidStartTerminalShellExecution(onCommandStart),
      vscode.window.onDidEndTerminalShellExecution(onCommandEnd),
    );
  }

  // Live comments: faint text at the end of the line, like "← Express route handler: POST /api/products".
  const faded = { margin: "0 0 0 2.5em", fontStyle: "italic" };
  liveInfo = vscode.window.createTextEditorDecorationType({ after: { ...faded, color: new vscode.ThemeColor("editorCodeLens.foreground") } });
  liveWarn = vscode.window.createTextEditorDecorationType({ after: { ...faded, color: new vscode.ThemeColor("editorWarning.foreground") } });
  context.subscriptions.push(liveInfo, liveWarn);
  const liveCleanup = setInterval(() => applyLive(), 30000); // old comments fade away after 2 minutes

  const heartbeat = setInterval(checkConnection, 20000);
  context.subscriptions.push({ dispose: () => { clearInterval(heartbeat); clearInterval(liveCleanup); } });
  checkConnection();
}

// When the window closes or reloads: tell Kiritan there's no editor any more (best effort, at most 1 s), so the file
// isn't used during the minute Kiritan waits before it counts the window as gone.
function deactivate() {
  clearTimeout(sendTimer);
  if (!connected || !channel) return undefined;
  return Promise.race([channel.post("/context", { state: "none" }), new Promise((resolve) => setTimeout(resolve, 1000))]);
}

const settings = () => vscode.workspace.getConfiguration("kiritan");
const sharing = () => settings().get("shareContext", true);

// ---------- Talking to Kiritan ----------

function readBridge() {
  try {
    const stat = fs.statSync(BRIDGE_FILE);
    if (stat.mtimeMs !== bridgeCache.mtimeMs) {
      const info = JSON.parse(fs.readFileSync(BRIDGE_FILE, "utf8"));
      bridgeCache = { mtimeMs: stat.mtimeMs, info: info.port && info.token ? info : null };
    }
    return bridgeCache.info;
  } catch {
    bridgeCache = { mtimeMs: 0, info: null };
    return null;
  }
}

// Every request carries this window's session (X-Kiritan-Session): its sign of life for Kiritan.
function request(method, route, body, timeoutMs = 3000) {
  return lib.bridgeRequest(readBridge(), method, route, body, { session, userAgent: `kiritan-vscode/${VERSION} (${vscode.env.appName})`, timeoutMs });
}

async function checkConnection() {
  const result = await request("GET", "/health");
  setConnected(result.ok);
  if (result.ok) scheduleContext(0); // also notices a file deleted outside VS Code (only a CHANGE is ever sent)
}

function setConnected(value) {
  if (value && !connected) {
    connected = true;
    log(`Connected to Kiritan (protocol 2, this window's session ${session.slice(0, 8)}…).`);
    lastSentHash = ""; // send the current context again after (re)connecting
    sendFocus(lib.initialFocus(process.env, vscode.window.state.focused));
    scheduleContext(200);
    eventSeq = -1;
    setTimeout(pollEvents, 0); // start listening for Code-with-me proposals
  }
  if (!value && connected) log("Lost the connection to Kiritan.");
  connected = value;
  updateStatus();
}

function updateStatus() {
  if (!statusItem) return;
  if (!sharing()) {
    statusItem.text = "$(debug-pause) Kiritan";
    statusItem.tooltip = "Kiritan: sharing is paused. Click for options.";
  } else if (connected) {
    statusItem.text = "$(hubot) Kiritan";
    statusItem.tooltip = "Kiritan is connected and sees your open file. Click for options.";
  } else {
    statusItem.text = "$(debug-disconnect) Kiritan";
    statusItem.tooltip = "Kiritan isn't running. Start it with Start-Mentor.cmd. Click for options.";
  }
}

// ---------- Sharing what you're working on ----------

function scheduleContext(delayMs) {
  clearTimeout(sendTimer);
  const wait = delayMs ?? Math.max(500, settings().get("debounceMs", 2000));
  sendTimer = setTimeout(sendContext, wait);
}

// What Kiritan should know about the active editor right now (lib.describeEditor). A file that isn't shared is
// never read here beyond its name: its text is only read once it's known to be shareable.
function currentEditorState() {
  const workspaceFolders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  if (!sharing()) return lib.describeEditor({ paused: true });
  const editor = vscode.window.activeTextEditor;
  if (!editor) return lib.describeEditor({ doc: null, workspaceFolders });
  const doc = editor.document;
  const maxBytes = Math.max(1, settings().get("maxFileKB", 60)) * 1024;
  if (!lib.shareableDocument({ scheme: doc.uri.scheme, fsPath: doc.uri.fsPath, length: 0, maxBytes }).ok) {
    return lib.describeEditor({ doc: { scheme: doc.uri.scheme, fsPath: doc.uri.fsPath }, maxBytes, workspaceFolders });
  }
  const sel = editor.selection;
  return lib.describeEditor({
    doc: {
      scheme: doc.uri.scheme,
      fsPath: doc.uri.fsPath,
      uri: doc.uri.toString(),
      text: doc.getText(),
      languageId: doc.languageId,
      isDirty: doc.isDirty,
      exists: fs.existsSync(doc.uri.fsPath), // false: deleted (or unreachable); Kiritan then keeps no content
    },
    maxBytes,
    cursor: { line: sel.active.line + 1, character: sel.active.character + 1 },
    selection: sel.isEmpty ? null : { startLine: sel.start.line + 1, endLine: sel.end.line + 1, text: doc.getText(sel).slice(0, 8000) },
    diagnostics: lib.summarizeDiagnostics(vscode.languages.getDiagnostics(doc.uri).map((d) => ({
      line: d.range.start.line,
      severity: d.severity,
      message: d.message,
      source: d.source,
      code: typeof d.code === "object" && d.code !== null ? d.code.value : d.code,
    }))),
    workspaceFolders,
    appName: vscode.env.appName,
  });
}

function describeShare(ctx) {
  if (ctx.state === "none") return "no editor is open";
  if (ctx.state === "unshared") return { sensitive: "a file that might contain secrets is open (not shared)", "not-a-file": "an untitled or non-file document is open (not shared)", paused: "sharing is paused" }[ctx.reason] ?? "not shared";
  if (ctx.exists === false) return `${path.basename(ctx.file)} isn't on disk any more (deleted: not shared)`;
  const size = ctx.content == null ? "too big, name only" : `${(ctx.content.length / 1024).toFixed(1)} KB`;
  return `${path.basename(ctx.file)} (${size}, line ${ctx.cursor.line}, ${ctx.diagnostics.length} problem(s)${ctx.selection ? ", selection" : ""})`;
}

async function sendContext() {
  if (!channel) return;
  const ctx = currentEditorState();
  const hash = lib.hashContext(ctx);
  if (hash === lastSentHash) return; // nothing changed, so nothing is sent
  const result = await channel.post("/context", ctx);
  setConnected(result.ok || result.status >= 400);
  if (result.ok) {
    lastSentHash = hash;
    log(`Shared: ${describeShare(ctx)}${result.body?.applied === false ? ` (Kiritan ignored it: ${result.body.reason})` : ""}`);
  } else if (result.status >= 400) {
    log(`Kiritan refused the editor update (${result.status}): ${result.body?.error ?? "no reason given"}`);
  }
}

// Protocol 2: this window gained or lost focus. Losing focus (to Kiritan's window, say) doesn't make Kiritan forget it.
function sendFocus(focused) {
  if (!connected || !channel) return;
  channel.post("/focus", focused ? { focused: true, focusAt: Date.now() } : { focused: false }).then((result) => {
    if (result.status >= 400 && result.status !== 404) log(`Kiritan refused the focus update (${result.status}): ${result.body?.error ?? "no reason given"}`);
  });
}

// ---------- Terminal: output of coding commands ----------

function onCommandStart(event) {
  if (!sharing() || !settings().get("shareTerminalOutput", true)) return;
  const commandLine = event.execution.commandLine?.value ?? "";
  if (!lib.isShareableCommand(commandLine)) return;
  const record = { commandLine, cwd: event.execution.cwd?.fsPath ?? "", output: "" };
  terminalRuns.set(event.execution, record);
  // read() must start right away, or the beginning of the output is missed.
  (async () => {
    try {
      for await (const data of event.execution.read()) {
        if (record.output.length < 20000) record.output += data;
      }
    } catch { /* the terminal closed */ }
  })();
}

async function onCommandEnd(event) {
  const record = terminalRuns.get(event.execution);
  if (!record) return;
  terminalRuns.delete(event.execution);
  await new Promise((resolve) => setTimeout(resolve, 200)); // let the last output arrive
  const body = {
    commandLine: record.commandLine,
    cwd: record.cwd,
    exitCode: typeof event.exitCode === "number" ? event.exitCode : null,
    output: lib.cleanTerminalOutput(record.output),
  };
  const result = await channel.post("/terminal", body);
  if (result.ok) log(`Shared terminal command: ${body.commandLine} (exit code ${body.exitCode ?? "unknown"})`);
}

// ---------- Commands ----------

function needEditor() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) vscode.window.showInformationMessage("Kiritan: open a file first.");
  return editor;
}

function filePayload(editor) {
  const doc = editor.document;
  const maxBytes = Math.max(1, settings().get("maxFileKB", 60)) * 1024;
  const check = lib.shareableDocument({ scheme: doc.uri.scheme, fsPath: doc.uri.fsPath, length: doc.getText().length, maxBytes });
  if (!check.ok) return null;
  return { file: doc.uri.fsPath, language: doc.languageId, content: check.tooBig ? null : doc.getText() };
}

async function sendCommand(command, payload) {
  const result = await request("POST", "/command", { command, ...payload });
  if (result.ok) {
    log(`Sent "${command}" to Kiritan.`);
    vscode.window.setStatusBarMessage("$(hubot) Sent to Kiritan. Look at her window for the answer.", 4000);
    return true;
  }
  if (result.status === 0) {
    vscode.window.showWarningMessage("Kiritan isn't running. Start it with Start-Mentor.cmd in your CODE_HERO folder.");
  } else {
    vscode.window.showWarningMessage(`Kiritan: ${result.body?.error ?? `request failed (${result.status})`}`);
  }
  return false;
}

async function askAboutSelection() {
  const editor = needEditor();
  if (!editor) return;
  const hasSelection = !editor.selection.isEmpty;
  const question = await vscode.window.showInputBox({
    title: "Ask Kiritan",
    prompt: hasSelection ? "What do you want to ask about the selected code?" : "What do you want to ask about this file?",
    placeHolder: "For example: Why does this print undefined?",
  });
  if (!question) return;
  await sendContext(); // make sure Kiritan has the latest code first
  const selection = hasSelection
    ? { startLine: editor.selection.start.line + 1, endLine: editor.selection.end.line + 1, text: editor.document.getText(editor.selection).slice(0, 8000) }
    : null;
  await sendCommand("ask", { question, selection });
}

async function explainFunction() {
  const editor = needEditor();
  if (!editor) return;
  const doc = editor.document;
  const payload = filePayload(editor);
  if (!payload) return vscode.window.showInformationMessage("Kiritan: this file isn't shared (it might contain secrets).");

  let start;
  let end;
  let name;
  if (!editor.selection.isEmpty) {
    start = editor.selection.start.line;
    end = editor.selection.end.line;
    name = "the selected code";
  } else {
    const raw = await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", doc.uri);
    const symbol = lib.findEnclosingFunction(lib.normalizeSymbols(raw), { line: editor.selection.active.line, character: editor.selection.active.character });
    if (!symbol) return vscode.window.showInformationMessage("Kiritan: put your cursor inside a function, or select some code, first.");
    start = symbol.range.start.line;
    end = symbol.range.end.line;
    name = symbol.name;
  }
  const code = doc.getText(new vscode.Range(start, 0, end, doc.lineAt(end).text.length));
  await sendContext(); // M2 Step 3: Kiritan uses the shared (validated) editor state, so make it current first
  await sendCommand("explain", { ...payload, name, code: code.slice(0, 8000), startLine: start + 1 });
}

// "Teach me this code": Kiritan finds the concepts in your selection (or the function around the
// cursor, or the whole file) and opens Teach mode on the most specific one.
async function teachCode() {
  const editor = needEditor();
  if (!editor) return;
  const doc = editor.document;
  const payload = filePayload(editor);
  if (!payload) return vscode.window.showInformationMessage("Kiritan: this file isn't shared (it might contain secrets).");
  let code = doc.getText(editor.selection);
  if (editor.selection.isEmpty) {
    const raw = await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", doc.uri);
    const symbol = lib.findEnclosingFunction(lib.normalizeSymbols(raw), { line: editor.selection.active.line, character: editor.selection.active.character });
    code = symbol
      ? doc.getText(new vscode.Range(symbol.range.start.line, 0, symbol.range.end.line, doc.lineAt(symbol.range.end.line).text.length))
      : doc.getText();
  }
  await sendContext(); // M2 Step 3: the shared editor state is what Kiritan uses
  await sendCommand("teach", { ...payload, code: code.slice(0, 8000) });
}

async function reviewFile(command) {
  const editor = needEditor();
  if (!editor) return;
  const payload = filePayload(editor);
  if (!payload) return vscode.window.showInformationMessage("Kiritan: this file isn't shared (it might contain secrets).");
  await sendContext(); // M2 Step 3: Kiritan reviews the shared editor state (your unsaved changes), so send it first
  await sendCommand(command, payload);
}

async function startGuidedSession() {
  const goal = await vscode.window.showInputBox({
    title: "Guided session with Kiritan",
    prompt: "What do you want to build or practice?",
    placeHolder: "For example: a function that finds the biggest number in a list",
  });
  if (!goal) return;
  const editor = vscode.window.activeTextEditor;
  await sendContext(); // M2 Step 3: the shared editor state is what Kiritan uses
  await sendCommand("guided-session", { goal, ...(editor ? filePayload(editor) ?? {} : {}) });
}

async function toggleSharing() {
  const next = !sharing();
  await settings().update("shareContext", next, vscode.ConfigurationTarget.Global);
  log(next ? "Sharing resumed." : "Sharing paused. Kiritan is told to forget the current file; nothing else is shared until you resume.");
  updateStatus();
  lastSentHash = "";
  scheduleContext(200); // resumed: the current file; paused: one "paused" message (no path, no content)
}

async function showMenu() {
  const items = [
    { label: "$(comment-discussion) Ask about the selected code", command: "kiritan.askAboutSelection" },
    { label: "$(symbol-method) Explain this function", command: "kiritan.explainFunction" },
    { label: "$(mortar-board) Teach me this code (8 steps)", command: "kiritan.teachCode" },
    { label: "$(checklist) Review this file", command: "kiritan.reviewFile" },
    { label: "$(tools) Full engineering review (A–F)", command: "kiritan.fullReview" },
    { label: "$(compass) Start a guided session", command: "kiritan.startGuidedSession" },
    { label: "$(wrench) Fix this (Kiritan writes, you accept)", command: "kiritan.fixThis" },
    { label: "$(edit) Write this for me (from a comment or selection)", command: "kiritan.writeThis" },
    { label: "$(beaker) Write tests for this file", command: "kiritan.writeTests" },
    { label: "$(project) Plan a project (file tree, database, steps)", command: "kiritan.planProject" },
    { label: "$(git-commit) Commit coach", command: "kiritan.commitCoach" },
    { label: sharing() ? "$(debug-pause) Pause sharing" : "$(play) Resume sharing", command: "kiritan.toggleSharing" },
    { label: "$(output) Show what was shared", run: () => output.show(true) },
  ];
  const picked = await vscode.window.showQuickPick(items, {
    title: `Kiritan (${connected ? "connected" : "not running"}${sharing() ? "" : ", sharing paused"})`,
  });
  if (!picked) return;
  if (picked.run) picked.run();
  else vscode.commands.executeCommand(picked.command);
}

// ---------- Code with me (v0.3.0) ----------

const sha1 = (text) => crypto.createHash("sha1").update(String(text ?? "")).digest("hex");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One waiting request at a time: Kiritan answers it as soon as she has something (or after 25 s).
async function pollEvents() {
  if (polling) return;
  polling = true;
  try {
    while (connected) {
      const result = await request("GET", `/events?after=${eventSeq}`, undefined, 35000);
      if (!result.ok || !result.body) {
        if (result.status === 0) break; // Kiritan closed: the heartbeat reconnects later
        await sleep(3000);
        continue;
      }
      if (result.body.seq < eventSeq) eventSeq = -1; // Kiritan restarted: start from now
      else eventSeq = result.body.seq;
      for (const event of result.body.events ?? []) handleEvent(event).catch((err) => log(`Couldn't handle ${event.type}: ${err.message}`));
    }
  } finally {
    polling = false;
  }
}

async function handleEvent({ type, data }) {
  if (type === "proposal") return showProposal(data);
  if (type === "apply") return applyProposal(data, "window");
  if (type === "gate") return askGate(data);
  if (type === "live") return showLive(data);
  if (type === "resolved") proposals.delete(data.id);
  return undefined;
}

async function showProposal(p) {
  proposals.set(p.id, p);
  log(`Kiritan proposed a change to ${p.files.map((f) => f.label).join(", ")} (${p.ok ? "checks passed" : "checks FAILED"}).`);
  const first = p.files[0];
  const right = vscode.Uri.from({ scheme: PROPOSAL_SCHEME, path: `/${path.basename(first.path)}.after`, query: `id=${p.id}&file=0` });
  const left = first.isNew ? vscode.Uri.from({ scheme: PROPOSAL_SCHEME, path: `/${path.basename(first.path)}.before`, query: `id=${p.id}&file=0` }) : vscode.Uri.file(first.path);
  await vscode.commands.executeCommand("vscode.diff", left, right, `Kiritan's change: ${path.basename(first.path)} (left: now · right: proposed)`, { preview: true, preserveFocus: true });
  const more = p.files.length > 1 ? ` (+${p.files.length - 1} more file)` : "";
  const checks = p.checks.join(" ");
  const choice = await (p.ok ? vscode.window.showInformationMessage : vscode.window.showWarningMessage)(
    `Kiritan: ${p.plan || "Here's my change."}${more} ${checks}`, "Accept", "Reject",
  );
  if (!proposals.has(p.id)) return undefined; // already decided in Kiritan's window
  if (choice === "Accept") return applyProposal(p, "vscode");
  if (choice === "Reject") {
    proposals.delete(p.id);
    await request("POST", "/proposal", { id: p.id, action: "rejected" });
  }
  return undefined;
}

// Applies every file as ONE workspace edit (one Ctrl+Z undoes it). Unsaved: you save when you're happy.
async function applyProposal(p, from) {
  const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  const report = (action, message) => request("POST", "/proposal", { id: p.id, action, message });
  const edit = new vscode.WorkspaceEdit();
  for (const f of p.files) {
    if (!lib.canApplyTo(f.path, folders)) {
      await report("failed", `${f.label} isn't inside the folder open in VS Code.`);
      return vscode.window.showWarningMessage(`Kiritan: I can only change files inside the folder you have open (${f.label} isn't).`);
    }
    const uri = vscode.Uri.file(f.path);
    if (f.isNew) {
      if (fs.existsSync(f.path)) {
        await report("stale");
        return vscode.window.showWarningMessage(`Kiritan: ${f.label} already exists now, so I didn't overwrite it. Ask me again.`);
      }
      edit.createFile(uri, { ignoreIfExists: false });
      edit.insert(uri, new vscode.Position(0, 0), f.after);
    } else {
      const doc = await vscode.workspace.openTextDocument(uri);
      if (sha1(doc.getText()) !== f.beforeHash) {
        await report("stale");
        return vscode.window.showWarningMessage(`Kiritan: ${f.label} changed after I wrote my proposal, so I didn't apply it. Ask me again.`);
      }
      edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), f.after);
    }
  }
  const ok = await vscode.workspace.applyEdit(edit);
  proposals.delete(p.id);
  if (!ok) {
    await report("failed", "VS Code refused the edit.");
    return vscode.window.showWarningMessage("Kiritan: VS Code couldn't apply the change.");
  }
  await report("applied");
  log(`Applied Kiritan's change (${from === "window" ? "accepted in Kiritan's window" : "accepted here"}).`);
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(p.files[0].path));
  await vscode.window.showTextDocument(doc, { preview: false });
  vscode.window.setStatusBarMessage("$(hubot) Kiritan's change is applied. Ctrl+Z undoes it; save when you're happy.", 8000);
  return undefined;
}

async function askGate(gate) {
  const choice = await vscode.window.showInformationMessage(`Kiritan: ${gate.message}`, "Hint first", "Write it anyway");
  if (choice) await request("POST", "/command", { command: "code-gate", answer: choice === "Write it anyway" ? "write" : "hint" });
}

async function codeCommand(command, extra = {}) {
  const editor = needEditor();
  if (!editor) return;
  const payload = filePayload(editor);
  if (!payload) return vscode.window.showInformationMessage("Kiritan: this file isn't shared (it might contain secrets).");
  await sendContext(); // Kiritan gets the latest code and problems first
  await sendCommand(command, { ...payload, ...extra });
}

async function writeThis() {
  const editor = needEditor();
  if (!editor) return;
  let instruction = lib.instructionAt(editor.document.getText(), editor.selection.active.line + 1, editor.document.getText(editor.selection));
  if (!instruction) {
    instruction = await vscode.window.showInputBox({
      title: "Kiritan: write this for me",
      prompt: "What should Kiritan write in this file?",
      placeHolder: "For example: a function that returns the biggest number in a list",
    });
  }
  if (instruction) await codeCommand("write", { instruction });
}

// ---------- Live comments and planning (v0.4.0) ----------

const fileKey = (p) => path.resolve(p).toLowerCase();

function showLive({ path: file, items }) {
  if (!settings().get("liveComments", true)) return;
  const key = fileKey(file);
  let marks = liveMarks.get(key) ?? [];
  for (const item of items) {
    marks = marks.filter((m) => m.line !== item.line);
    marks.push({ ...item, at: Date.now() });
  }
  liveMarks.set(key, marks.slice(-6));
  applyLive();
}

function applyLive() {
  if (!liveInfo) return;
  const fresh = (m) => Date.now() - m.at < 120000;
  for (const editor of vscode.window.visibleTextEditors) {
    const doc = editor.document;
    const marks = (liveMarks.get(fileKey(doc.uri.fsPath)) ?? []).filter(fresh).filter((m) => m.line >= 1 && m.line <= doc.lineCount);
    const toDecoration = (m) => {
      const end = doc.lineAt(m.line - 1).range.end;
      return { range: new vscode.Range(end, end), renderOptions: { after: { contentText: `← ${m.label}` } } };
    };
    editor.setDecorations(liveInfo, marks.filter((m) => m.level !== "warn").map(toDecoration));
    editor.setDecorations(liveWarn, marks.filter((m) => m.level === "warn").map(toDecoration));
  }
}

async function planProject() {
  const goal = await vscode.window.showInputBox({
    title: "Kiritan: plan a project",
    prompt: "What do you want to build? Kiritan plans the file tree, database, endpoints and steps.",
    placeHolder: "For example: a shopping API with products and orders, using PostgreSQL",
  });
  if (!goal) return;
  const editor = vscode.window.activeTextEditor;
  await sendContext();
  await sendCommand("plan", { goal, ...(editor ? filePayload(editor) ?? {} : {}) });
}

// The 💡 lightbulb on a red underline gets "Kiritan: Fix this".
function provideCodeActions(document, _range, context) {
  if (!context.diagnostics.length) return [];
  const action = new vscode.CodeAction("Kiritan: Fix this (you review it first)", vscode.CodeActionKind.QuickFix);
  action.command = { command: "kiritan.fixThis", title: "Kiritan: Fix this" };
  action.diagnostics = [...context.diagnostics];
  return [action];
}

function log(message) {
  output?.appendLine(`[${new Date().toLocaleTimeString()}] ${message}`);
}

module.exports = { activate, deactivate };
