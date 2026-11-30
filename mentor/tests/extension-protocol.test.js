// M2 Step 2: the extension's protocol 2, end to end without VS Code. These tests drive the EXTENSION'S OWN code
// (kiritan-vscode/lib.js: the session id, the state channel, describeEditor and bridgeRequest, exactly what
// extension.js uses) against the real bridge and core. VS Code itself is played by the test: which editor is active,
// focus changes, closing a window. A fake clock (deps.now) and awaited requests give a fixed order: no sleeps.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

import { startBridge } from "../bridge.js";
import { startFakeOllama, lastUserMessage } from "./helpers/fake-ollama.js";
import { makeMentor, waitFor } from "./helpers/mentor-setup.js";

const ext = createRequire(import.meta.url)("../../kiritan-vscode/lib.js");
const MINUTE = 60_000;

let fake;
test.before(async () => { fake = await startFakeOllama(); });
test.after(async () => { await fake.close(); });

// The URI exactly as vscode.Uri.file(path).toString() writes it: lower-case drive letter, ':' as %3A.
function vscodeUri(file) {
  const forward = file.replace(/\\/g, "/");
  return `file:///${forward[0].toLowerCase()}%3A${encodeURI(forward.slice(2))}`;
}

async function setup(t) {
  let clock = Date.now();
  const ctx = await makeMentor(t, fake, {}, { now: () => clock });
  const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-extp-"));
  const bridge = await startBridge(ctx.mentor, { file: path.join(bridgeDir, "bridge.json") });
  t.after(async () => {
    await bridge.close();
    fs.rmSync(bridgeDir, { recursive: true, force: true });
  });
  const info = { port: bridge.port, token: bridge.token };
  const now = () => clock;

  /** One VS Code window (one extension host): its own session and channel, as extension.js makes them. */
  const openWindow = (folder) => {
    const session = ext.newSessionId();
    const channel = ext.createStateChannel({ session, send: (route, body) => ext.bridgeRequest(info, "POST", route, body, { session }), now });
    // What extension.js's currentEditorState() builds for this editor (the doc as VS Code would describe it).
    const spec = (file, extra = {}) => {
      if (file === null) return { doc: null, workspaceFolders: [folder] };
      const onDisk = fs.existsSync(file);
      const text = onDisk ? fs.readFileSync(file, "utf8") : "";
      const scheme = extra.scheme ?? "file";
      return {
        doc: { scheme, fsPath: file, uri: scheme === "file" ? vscodeUri(file) : `${scheme}:${path.basename(file)}`, text, languageId: "javascript", isDirty: false, exists: onDisk },
        maxBytes: 60 * 1024, cursor: { line: 1, character: 1 }, selection: null, diagnostics: [], workspaceFolders: [folder], appName: "Visual Studio Code",
        ...extra,
      };
    };
    return {
      session,
      channel,
      heartbeat: () => ext.bridgeRequest(info, "GET", "/health", undefined, { session }),
      focus: (focused) => channel.post("/focus", focused ? { focused: true, focusAt: now() } : { focused: false }),
      show: (file, extra) => channel.post("/context", ext.describeEditor(spec(file, extra))),
      pause: () => channel.post("/context", ext.describeEditor({ paused: true })),
      run: (cwd, exitCode, output) => channel.post("/terminal", { commandLine: "node app.js", cwd, exitCode, output }),
      close: () => channel.post("/context", { state: "none" }), // what deactivate() sends when the window closes
      spec,
    };
  };
  const write = (rel, text) => ctx.write(rel, text);
  const state = () => {
    ctx.mentor.sweepEditors();
    return ctx.mentor.workContext.stateForTests();
  };
  const lastPrompt = () => lastUserMessage(fake.requests.filter((r) => r.path === "/api/chat").at(-1).body);
  const askAndWait = async (question) => {
    const before = ctx.done().length;
    ctx.mentor.ask(question);
    await waitFor(() => ctx.done().length === before + 1, 15000, "the answer");
  };
  return { ...ctx, bridge, info, openWindow, write, state, lastPrompt, askAndWait, now, tick: (ms) => { clock += ms; } };
}

const applied = (res) => res.ok && res.body?.applied === true;

test("a new window: its heartbeat names its session, focus makes it active, and its live file is what Kiritan uses", async (t) => {
  const { mentor, root, openWindow, write } = await setup(t);
  const a = write("projects/a/app.js", "const A_MARKER = 1;\n");
  const win = openWindow(path.join(root, "projects", "a"));
  assert.equal((await win.heartbeat()).status, 200);
  assert.equal(mentor.activeEditor(), null, "connected, but no window has focus yet");
  assert.ok(applied(await win.focus(true)));
  assert.ok(applied(await win.show(a)));
  assert.equal(mentor.activeEditor().file, a);
  assert.equal(mentor.activeEditor().content, "const A_MARKER = 1;\n");
  assert.equal(mentor.editorSummary().state, "live");
  assert.equal(win.channel.lastSeq(), 2);
});

test("fired all at once, one window's messages still arrive in order: none is dropped as stale", async (t) => {
  const { mentor, root, openWindow, write } = await setup(t);
  const folder = path.join(root, "projects", "a");
  const a = write("projects/a/a.js", "1;\n");
  const b = write("projects/a/b.js", "2;\n");
  const win = openWindow(folder);
  await win.heartbeat();
  const results = await Promise.all([win.focus(true), win.show(a), win.show(b), win.run(folder, 1, "boom")]);
  assert.deepEqual(results.map((r) => r.body?.applied), [true, true, true, true], "the focus message wasn't lost to a newer context");
  assert.equal(mentor.activeEditor().file, b);
  assert.equal(win.channel.lastSeq(), 4);
});

test("reload = a new session: numbering starts again, and the old session's late messages never replace the new context", async (t) => {
  const { mentor, root, openWindow, write, tick } = await setup(t);
  const folder = path.join(root, "projects", "a");
  const before = write("projects/a/before-reload.js", "1;\n");
  const after = write("projects/a/after-reload.js", "2;\n");
  const old = openWindow(folder);
  await old.focus(true);
  for (let i = 0; i < 5; i++) await old.show(before); // the old session reaches seq 6
  tick(10);
  const fresh = openWindow(folder); // the window reloaded: a new extension host, a new session
  assert.notEqual(fresh.session, old.session);
  assert.ok(applied(await fresh.focus(true)), "seq 1 of the new session is accepted (never compared with the old one's 6)");
  assert.ok(applied(await fresh.show(after)));
  assert.ok(applied(await old.show(before)), "a late message of the old session updates only the old session...");
  assert.equal(mentor.activeEditor().file, after, "...never the active context");
});

test("an inactive window's messages arriving after the active window's never replace its context", async (t) => {
  const { mentor, root, openWindow, write, tick, now } = await setup(t);
  const a = write("projects/a/a.js", "const A_MARKER = 1;\n");
  const b = write("projects/b/b.js", "const B_MARKER = 1;\n");
  const winA = openWindow(path.join(root, "projects", "a"));
  const winB = openWindow(path.join(root, "projects", "b"));
  const bGainedAt = now(); // B gained focus first (fake clock), but its message is delivered after A's
  tick(5);
  await winA.focus(true);
  await winA.show(a);
  for (let i = 0; i < 3; i++) assert.ok(applied(await winB.show(b)), "B's messages are accepted for B...");
  assert.equal(mentor.activeEditor().file, a, "...but A stays the active window");
  assert.ok(applied(await winB.channel.post("/focus", { focused: true, focusAt: bGainedAt })), "B's focus event from before A's, delivered late");
  assert.equal(mentor.activeEditor().file, a, "can't steal the active status either");
});

test("focus moving to Kiritan keeps the active window; a real focus gain by another window switches to it", async (t) => {
  const { mentor, root, openWindow, write, tick } = await setup(t);
  const a = write("projects/a/a.js", "1;\n");
  const b = write("projects/b/b.js", "2;\n");
  const winA = openWindow(path.join(root, "projects", "a"));
  const winB = openWindow(path.join(root, "projects", "b"));
  await winA.focus(true);
  await winA.show(a);
  await winB.show(b);
  await winA.focus(false); // you clicked into Kiritan's window
  assert.equal(mentor.activeEditor().file, a);
  tick(5);
  await winB.focus(true);
  assert.equal(mentor.activeEditor().file, b, "B gained focus later: B is active");
  await winA.show(a);
  assert.equal(mentor.activeEditor().file, b);
});

test("the active window closes: its 'none' clears the context at once, then it goes silent; never a fallback to the other window", async (t) => {
  const { mentor, root, openWindow, write, tick } = await setup(t);
  const a = write("projects/a/a.js", "const A_MARKER = 1;\n");
  const b = write("projects/b/b.js", "const B_MARKER = 1;\n");
  const winA = openWindow(path.join(root, "projects", "a"));
  const winB = openWindow(path.join(root, "projects", "b"));
  await winB.focus(true);
  await winB.show(b);
  tick(5);
  await winA.focus(true);
  await winA.show(a);
  assert.ok(applied(await winA.close()), "deactivate() sends 'none'");
  assert.equal(mentor.activeEditor(), null, "at once: no file (no waiting for the 60 s timeout)");
  for (let i = 0; i < 4; i++) { tick(20_000); await winB.heartbeat(); }
  mentor.sweepEditors();
  assert.equal(mentor.activeEditor(), null, "A went silent and was removed: still no file, B is not used instead");
  await winB.focus(true);
  assert.equal(mentor.activeEditor().file, b, "(control: B reports focus, and only then is it used)");
});

test("unsafe or gone editors clear the previous file at once: .env, untitled, no editor, deleted, paused (no path or content sent for them)", async (t) => {
  const { mentor, root, openWindow, write, state } = await setup(t);
  const folder = path.join(root, "projects", "shop");
  const app = write("projects/shop/app.js", "const PREVIOUS_FILE_MARKER = 1;\n");
  const env = write("projects/shop/.env", "GREETING=ENV_FILE_MARKER\n");
  const win = openWindow(folder);
  await win.focus(true);
  const transitions = [
    [".env", () => win.show(env), { state: "unshared", reason: "sensitive" }],
    ["an untitled document", () => win.show(path.join(folder, "Untitled-1"), { scheme: "untitled" }), { state: "unshared", reason: "not-a-file" }],
    ["no editor", () => win.show(null), { state: "none", reason: null }],
    ["paused sharing", () => win.pause(), { state: "unshared", reason: "paused" }],
  ];
  for (const [label, go, expected] of transitions) {
    await win.show(app);
    assert.equal(mentor.activeEditor()?.file, app, `${label}: (the previous file is active first)`);
    assert.ok(applied(await go()), label);
    assert.equal(mentor.activeEditor(), null, `${label}: the previous file is no longer used`);
    assert.deepEqual({ state: mentor.workContext.editorState().state, reason: mentor.workContext.editorState().reason }, expected, label);
    assert.doesNotMatch(JSON.stringify(state()), /PREVIOUS_FILE_MARKER|ENV_FILE_MARKER/, `${label}: neither file's content is kept`);
  }
  const body = ext.describeEditor(win.spec(env));
  assert.deepEqual(Object.keys(body).sort(), ["reason", "state", "workspaceFolders"], "what the extension sends for .env: no path, no content");
  // Deleted on disk while still open in a tab.
  const doomed = write("projects/shop/doomed.js", "const DOOMED_MARKER = 1;\n");
  await win.show(doomed);
  fs.rmSync(doomed);
  assert.ok(applied(await win.show(doomed)), "the extension notices (delete event or heartbeat) and says exists:false");
  assert.equal(mentor.workContext.editorState().state, "deleted");
  assert.equal(mentor.activeEditor(), null);
  assert.doesNotMatch(JSON.stringify(state()), /DOOMED_MARKER/);
});

test("a typed question attaches only the active window's live file, and nothing once that window shows a secret file", async (t) => {
  const { root, openWindow, write, lastPrompt, askAndWait, tick } = await setup(t);
  const a = write("projects/a/a.js", "const ACTIVE_WINDOW_MARKER = 1;\n");
  const b = write("projects/b/b.js", "const OTHER_WINDOW_MARKER = 1;\n");
  const env = write("projects/a/.env", "GREETING=ENV_QUESTION_MARKER\n");
  const winA = openWindow(path.join(root, "projects", "a"));
  const winB = openWindow(path.join(root, "projects", "b"));
  await winB.focus(true);
  await winB.show(b);
  tick(5);
  await winA.focus(true);
  await winA.show(a);
  await askAndWait("what does this do?");
  assert.match(lastPrompt(), /ACTIVE_WINDOW_MARKER/);
  assert.doesNotMatch(lastPrompt(), /OTHER_WINDOW_MARKER/);
  await winA.show(env);
  await askAndWait("what does this do?");
  assert.doesNotMatch(lastPrompt(), /ACTIVE_WINDOW_MARKER|OTHER_WINDOW_MARKER|ENV_QUESTION_MARKER/, "no file at all: not the old one, not the other window's, not the secret one");
});

test("heartbeats keep a window connected; 60 s of silence disconnects it (fake clock)", async (t) => {
  const { mentor, root, openWindow, write, tick } = await setup(t);
  const a = write("projects/a/a.js", "1;\n");
  const win = openWindow(path.join(root, "projects", "a"));
  await win.focus(true);
  await win.show(a);
  for (let i = 0; i < 6; i++) { tick(20_000); await win.heartbeat(); }
  assert.equal(mentor.activeEditor()?.file, a, "two minutes, heartbeats every 20 s: still connected");
  tick(MINUTE + 1);
  assert.equal(mentor.activeEditor(), null, "61 s of silence: disconnected");
  assert.equal(mentor.editorConnected, false);
});

test("provenance: an editor message altered after the extension built it is refused (400), and nothing changes", async (t) => {
  const { mentor, root, openWindow, write, state } = await setup(t);
  const folder = path.join(root, "projects", "a");
  const a = write("projects/a/a.js", "const ORIGINAL = 1;\n");
  const other = write("projects/a/other.js", "2;\n");
  const win = openWindow(folder);
  await win.focus(true);
  await win.show(a);
  const before = state();
  const built = ext.describeEditor(win.spec(a));
  for (const [label, tamper] of [
    ["content changed after hashing", (b) => { b.content = "const INJECTED = 1;\n"; }],
    ["the URI of another file", (b) => { b.uri = vscodeUri(other); }],
    ["a selection that isn't in the content", (b) => { b.selection = { startLine: 1, endLine: 1, text: "NOT_IN_FILE" }; }],
  ]) {
    const body = structuredClone(built);
    tamper(body);
    const res = await win.channel.post("/context", body);
    assert.equal(res.status, 400, label);
    assert.deepEqual(state().sessions.map((s) => s.editor), before.sessions.map((s) => s.editor), `${label}: nothing changed`);
  }
  assert.equal(mentor.activeEditor().content, "const ORIGINAL = 1;\n");
});

test("terminal runs through the channel are tagged to their window: only the active window's failed run goes with a question", async (t) => {
  const { mentor, root, openWindow, write, lastPrompt, askAndWait, tick } = await setup(t);
  mentor.state.autoReview = false;
  const a = write("projects/a/a.js", "1;\n");
  const b = write("projects/b/b.js", "2;\n");
  const winA = openWindow(path.join(root, "projects", "a"));
  const winB = openWindow(path.join(root, "projects", "b"));
  await winB.focus(true);
  await winB.show(b);
  tick(5);
  await winA.focus(true);
  await winA.show(a);
  await winB.run(path.join(root, "projects", "b"), 1, "B_WINDOW_RUN_MARKER");
  await winA.run(path.join(root, "projects", "a"), 0, "A_SUCCESS_MARKER");
  await askAndWait("why?");
  assert.doesNotMatch(lastPrompt(), /B_WINDOW_RUN_MARKER|A_SUCCESS_MARKER|My last terminal command/);
  await winA.run(path.join(root, "projects", "a"), 1, "A_FAILURE_MARKER");
  await askAndWait("why?");
  assert.match(lastPrompt(), /A_FAILURE_MARKER/);
});

test("the old 0.4.0 extension (no session) is blocked once a protocol-2 window has connected", async (t) => {
  const { mentor, root, openWindow, write, info } = await setup(t);
  const a = write("projects/a/a.js", "1;\n");
  const legacyFile = write("projects/a/legacy.js", "2;\n");
  const win = openWindow(path.join(root, "projects", "a"));
  await win.heartbeat();
  const legacy = await ext.bridgeRequest(info, "POST", "/context", { file: legacyFile, content: "2;\n" }, { session: null });
  assert.deepEqual(legacy.body, { ok: true, applied: false, reason: "legacy-blocked" });
  await win.focus(true);
  await win.show(a);
  assert.equal(mentor.activeEditor().file, a);
});
