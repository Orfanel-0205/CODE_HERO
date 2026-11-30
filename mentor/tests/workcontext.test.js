// M2 Step 1: WorkContext, the one place that knows what you're working on (docs/m2-plan.md).
// Unit tests: every message is a direct call in a fixed order, with a fake clock, so there are no timers, no sleeps and
// no timing luck. "Nothing changed" is always checked against the whole state (stateForTests), not one field.
// The same race suite runs over real HTTP in workcontext-bridge.test.js.

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  WorkContext, ContextMessageError, isSensitivePath, validateFilePath, SENSITIVE_FILE, SENSITIVE_FOLDER, PROTOCOL,
  MAX_SESSIONS, MAX_TOMBSTONES, TERMINAL_RETENTION_MS, MAX_TERMINAL_RUNS_PER_SESSION, FOCUS_PAST_MS, FOCUS_FUTURE_MS, MAX_PATH_LENGTH,
} from "../workcontext.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const T0 = 1_700_000_000_000;
const MINUTE = 60_000;

// Session ids are made at runtime (32 lowercase hex characters), never written out in the file.
const sid = (name) => crypto.createHash("md5").update(`kiritan-test-session-${name}`).digest("hex");

function setup(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-wc-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let clock = T0;
  const analyzed = [];
  const wc = new WorkContext({ root, now: () => clock, analyze: (file) => { analyzed.push(file); return { concepts: [], mistakes: [] }; }, ...options });
  const at = (rel) => path.join(root, ...rel.split("/"));
  const write = (rel, text = "1;\n") => {
    const file = at(rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  return { wc, root, at, write, analyzed, tick: (ms) => { clock += ms; }, now: () => clock };
}

// The messages a protocol-2 window sends. Since M2 Step 2 a "live" message carries its provenance: the file:// URI of
// its path, and the SHA-256 and size of its content (computed here from the final content, like the extension does).
const msg = (session, seq, fields = {}) => ({ protocol: PROTOCOL, session, seq, ...fields });
const hashOf = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");
const proofOf = (content) => (typeof content === "string" ? { contentHash: hashOf(content), bytes: Buffer.byteLength(content, "utf8") } : { bytes: 4096 });
const live = (session, seq, file, fields = {}) => {
  const content = Object.hasOwn(fields, "content") ? fields.content : `// CONTENT_OF_${path.basename(file)}\n`;
  return msg(session, seq, { state: "live", file, uri: pathToFileURL(file).href, content, ...proofOf(content), ...fields });
};
const focus = (session, seq, focused, focusAt) => msg(session, seq, { focused, ...(focusAt === undefined ? {} : { focusAt }) });
const run = (session, seq, cwd, exitCode, output = "boom", commandLine = "node app.js") => msg(session, seq, { commandLine, cwd, exitCode, output });

/** The message is refused with a 400 error, and the whole state is exactly what it was before. */
function assertRefused(wc, send, label) {
  const before = wc.stateForTests();
  assert.throws(send, (err) => err instanceof ContextMessageError && err.status === 400, label);
  assert.deepEqual(wc.stateForTests(), before, `${label}: nothing changed`);
}

const sessionOf = (wc, id) => wc.stateForTests().sessions.find((s) => s.id === id);

// ======================= The deterministic race suite (R1–R10) =======================

test("R1: seq 42, then 41: 41 is refused as stale and the active context stays 42", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  assert.deepEqual(wc.receiveContext(live(s1, 42, at("projects/p/file42.js"))), { applied: true, affectsActive: true });
  const before = wc.stateForTests();
  assert.deepEqual(wc.receiveContext(live(s1, 41, at("projects/p/file41.js"))), { applied: false, reason: "stale", affectsActive: false });
  assert.equal(wc.activeEditor().file, at("projects/p/file42.js"));
  assert.deepEqual(wc.stateForTests(), before, "the stale message changed nothing");
});

test("R2: the same seq twice: the second is stale and the message is processed once", (t) => {
  const { wc, at, analyzed, tick } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  const m = live(s1, 42, at("projects/p/app.js"));
  assert.equal(wc.receiveContext(m).applied, true);
  const firstUpdate = wc.activeEditor().updatedAt;
  tick(1000);
  assert.deepEqual(wc.receiveContext(m), { applied: false, reason: "stale", affectsActive: false });
  assert.equal(wc.activeEditor().updatedAt, firstUpdate, "not applied a second time");
  assert.equal(analyzed.length, 1, "the code reader ran once (a stale message isn't even parsed)");
});

test("R3: seq 42, then 43: 43 is applied", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 42, at("projects/p/a.js")));
  assert.deepEqual(wc.receiveContext(live(s1, 43, at("projects/p/b.js"))), { applied: true, affectsActive: true });
  assert.equal(wc.activeEditor().file, at("projects/p/b.js"));
  assert.equal(sessionOf(wc, s1).lastSeq, 43);
});

const BAD_SEQS = [
  ["missing", undefined], ["null", null], ["0", 0], ["-1", -1], ["41.5", 41.5], ['the string "42"', "42"],
  ["2^53 (not a safe integer)", 2 ** 53], ["a huge string", "9".repeat(400)], ["NaN", NaN], ["Infinity", Infinity],
  ["true", true], ["an object", { n: 42 }], ["an array", [42]],
];

test("R4: a malformed seq is refused (400) on every state message, and nothing changes", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  const project = at("projects/p");
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 10, at("projects/p/accepted.js"), { workspaceFolders: [project] }));
  wc.addTerminalRun(run(s1, 11, project, 1, "ACCEPTED_RUN"));
  const senders = {
    context: (m) => wc.receiveContext(m),
    focus: (m) => wc.receiveFocus(m),
    terminal: (m) => wc.addTerminalRun(m),
  };
  const bodies = {
    context: () => live(s1, 0, at("projects/p/other.js")),
    focus: () => focus(s1, 0, true),
    terminal: () => run(s1, 0, project, 1, "OTHER_RUN"),
  };
  for (const [name, send] of Object.entries(senders)) {
    for (const [label, value] of BAD_SEQS) {
      const m = bodies[name]();
      if (value === undefined) delete m.seq;
      else m.seq = value;
      assertRefused(wc, () => send(m), `${name} with seq ${label}`);
    }
  }
  assert.equal(wc.activeEditor().file, at("projects/p/accepted.js"));
  assert.equal(sessionOf(wc, s1).lastSeq, 11);
});

test("R5: each window has its own counter: a new window at seq 1 takes focus; the old window's late messages update only itself", (t) => {
  const { wc, at, tick } = setup(t);
  const s1 = sid(1);
  const s2 = sid(2);
  wc.receiveFocus(focus(s1, 9, true));
  wc.receiveContext(live(s1, 10, at("projects/one/a.js")));
  assert.equal(wc.activeEditor().file, at("projects/one/a.js"), "(S1 is active at seq 10)");
  tick(1000);
  assert.deepEqual(wc.receiveFocus(focus(s2, 1, true)), { applied: true, activeChanged: true }, "S2's seq 1 is never compared with S1's 10");
  wc.receiveContext(live(s2, 2, at("projects/two/b.js")));
  assert.equal(wc.activeEditor().file, at("projects/two/b.js"), "active = S2");
  assert.deepEqual(wc.receiveContext(live(s1, 11, at("projects/one/c.js"))), { applied: true, affectsActive: false }, "S1's 11 is accepted...");
  assert.equal(wc.activeEditor().file, at("projects/two/b.js"), "...but updates only S1, never the active context");
  assert.equal(sessionOf(wc, s1).editor.file, at("projects/one/c.js"));
  assert.deepEqual(wc.receiveContext(live(s1, 5, at("projects/one/old.js"))), { applied: false, reason: "stale", affectsActive: false }, "S1's 5 is rejected");
  assert.equal(sessionOf(wc, s1).editor.file, at("projects/one/c.js"));
});

test("R6: the same session id with seq reset to 1 is rejected, even after the window was removed; a new id starts fresh", (t) => {
  const { wc, at, tick } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 10, at("projects/p/a.js")));
  assert.deepEqual(wc.receiveContext(live(s1, 1, at("projects/p/replayed.js"))), { applied: false, reason: "stale", affectsActive: false });
  assert.deepEqual(wc.receiveFocus(focus(s1, 1, true)), { applied: false, reason: "stale", activeChanged: false });
  assert.deepEqual(wc.addTerminalRun(run(s1, 1, at("projects/p"), 1)), { applied: false, reason: "stale" });
  // The window goes silent and is removed; its last seq is remembered (a tombstone), so old messages can't come back.
  tick(MINUTE + 1);
  assert.deepEqual(wc.sweep().removed, [s1]);
  assert.equal(sessionOf(wc, s1), undefined);
  assert.equal(wc.receiveContext(live(s1, 1, at("projects/p/replayed.js"))).reason, "stale", "still rejected after removal");
  wc.heartbeat(s1); // the window comes back to life
  assert.equal(wc.receiveContext(live(s1, 9, at("projects/p/replayed.js"))).reason, "stale", "and after it comes back");
  assert.equal(wc.receiveContext(live(s1, 11, at("projects/p/newer.js"))).applied, true, "(control: a newer seq is accepted)");
  const s3 = sid(3);
  assert.equal(wc.receiveContext(live(s3, 1, at("projects/p/fresh.js"))).applied, true, "a new session id starts at seq 1");
});

test("R7: A gains focus at 1000, B at 2000, B delivered first: B is active; A losing focus → B; B losing focus → still B", (t) => {
  const { wc, at, tick } = setup(t);
  const a = sid("A");
  const b = sid("B");
  tick(2500); // both focus events happened a moment ago (same machine clock)
  wc.receiveContext(live(a, 1, at("projects/a/a.js")));
  wc.receiveContext(live(b, 1, at("projects/b/b.js")));
  assert.deepEqual(wc.receiveFocus(focus(b, 2, true, T0 + 2000)), { applied: true, activeChanged: true });
  assert.deepEqual(wc.receiveFocus(focus(a, 2, true, T0 + 1000)), { applied: true, activeChanged: false }, "A's older focus arrives late: it doesn't win");
  assert.equal(wc.activeEditor().file, at("projects/b/b.js"), "active = B");
  wc.receiveFocus(focus(a, 3, false));
  assert.equal(wc.activeEditor().file, at("projects/b/b.js"), "A losing focus → B");
  wc.receiveFocus(focus(b, 3, false));
  assert.equal(wc.activeEditor().file, at("projects/b/b.js"), "B losing focus (you clicked into Kiritan) → still B");
  assert.equal(wc.stateForTests().activeId, b);
});

test("R8: an 'unshared' state (42) followed by an older .js context (41): it stays unshared", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  assert.equal(wc.receiveContext(msg(s1, 42, { state: "unshared", reason: "sensitive" })).applied, true);
  assert.equal(wc.receiveContext(live(s1, 41, at("projects/p/older.js"))).reason, "stale");
  assert.deepEqual(wc.editorState(), { state: "unshared", source: "protocol-2", reason: "sensitive" });
  assert.equal(wc.activeEditor(), null);
  assert.doesNotMatch(JSON.stringify(wc.stateForTests()), /CONTENT_OF_older/, "the older file's content was never stored");
});

test("R9: when the active window disconnects there is no active window, and no fallback until a window reports focus", (t) => {
  const { wc, at, tick } = setup(t);
  const a = sid("A");
  const b = sid("B");
  wc.receiveFocus(focus(b, 1, true));
  wc.receiveContext(live(b, 2, at("projects/b/b.js")));
  tick(100);
  wc.receiveFocus(focus(a, 1, true));
  wc.receiveContext(live(a, 2, at("projects/a/a.js")));
  assert.equal(wc.activeEditor().file, at("projects/a/a.js"), "(A is active; B is connected and had focus before)");
  for (let i = 0; i < 3; i++) {
    tick(20_000);
    wc.heartbeat(b); // B stays alive; A is silent
  }
  assert.equal(wc.activeEditor().file, at("projects/a/a.js"), "exactly 60 s of silence: A is still connected");
  tick(1);
  assert.equal(wc.activeEditor(), null, "61 s: A is disconnected, and B is NOT used instead (even before the sweep)");
  assert.equal(wc.editorState().state, "disconnected");
  assert.deepEqual(wc.sweep(), { removed: [a], activeCleared: true, legacyDisconnected: false });
  assert.equal(wc.stateForTests().activeId, null);
  assert.equal(wc.activeEditor(), null, "still no fallback to B after the sweep");
  assert.doesNotMatch(JSON.stringify(wc.stateForTests()), /CONTENT_OF_a\.js/, "the removed window's content is gone");
  assert.deepEqual(wc.receiveContext(live(b, 3, at("projects/b/b2.js"))), { applied: true, affectsActive: false }, "B sending context doesn't make it active");
  assert.equal(wc.activeEditor(), null);
  assert.deepEqual(wc.receiveFocus(focus(b, 4, true)), { applied: true, activeChanged: true }, "B reports focus...");
  assert.equal(wc.activeEditor().file, at("projects/b/b2.js"), "...and only then becomes active");
});

const BAD_ENVELOPES = [
  ["no session", (s) => ({ protocol: 2, seq: 1 })],
  ["a null session", () => ({ protocol: 2, session: null, seq: 1 })],
  ["an empty session", () => ({ protocol: 2, session: "", seq: 1 })],
  ["a 31-character session", (s) => ({ protocol: 2, session: s.slice(0, 31), seq: 1 })],
  ["a 33-character session", (s) => ({ protocol: 2, session: `${s}0`, seq: 1 })],
  ["an uppercase session", () => ({ protocol: 2, session: "A".repeat(32), seq: 1 })],
  ["a non-hex session", () => ({ protocol: 2, session: "g".repeat(32), seq: 1 })],
  ["a session with a space", (s) => ({ protocol: 2, session: ` ${s.slice(1)}`, seq: 1 })],
  ["a numeric session", () => ({ protocol: 2, session: 12345678, seq: 1 })],
  ["a session array", (s) => ({ protocol: 2, session: [s], seq: 1 })],
  ["protocol 1", (s) => ({ protocol: 1, session: s, seq: 1 })],
  ["protocol 3", (s) => ({ protocol: 3, session: s, seq: 1 })],
  ['protocol "2"', (s) => ({ protocol: "2", session: s, seq: 1 })],
  ["protocol null", (s) => ({ protocol: null, session: s, seq: 1 })],
  ["seq + session without protocol", (s) => ({ session: s, seq: 1 })],
  ["seq without protocol", () => ({ seq: 1 })],
  ["session without protocol", (s) => ({ session: s })],
  ['sentAt "now"', (s) => ({ protocol: 2, session: s, seq: 1, sentAt: "now" })],
  ["a negative sentAt", (s) => ({ protocol: 2, session: s, seq: 1, sentAt: -1 })],
  ["sentAt Infinity", (s) => ({ protocol: 2, session: s, seq: 1, sentAt: Infinity })],
];

test("R10: a malformed session id, an unknown protocol or a half envelope is refused (400) on every state message, and nothing changes", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  const fresh = sid("fresh");
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 2, at("projects/p/accepted.js")));
  const payload = {
    context: { state: "live", file: at("projects/p/x.js"), uri: pathToFileURL(at("projects/p/x.js")).href, content: "x", ...proofOf("x") },
    focus: { focused: true },
    terminal: { commandLine: "node x.js", cwd: at("projects/p"), exitCode: 1, output: "boom" },
  };
  const send = { context: (m) => wc.receiveContext(m), focus: (m) => wc.receiveFocus(m), terminal: (m) => wc.addTerminalRun(m) };
  for (const [name, body] of Object.entries(payload)) {
    for (const [label, make] of BAD_ENVELOPES) {
      assertRefused(wc, () => send[name]({ ...body, ...make(fresh) }), `${name}: ${label}`);
    }
  }
  assert.equal(wc.activeEditor().file, at("projects/p/accepted.js"));
  assert.equal(sessionOf(wc, fresh), undefined, "no window was created by a refused message");
});

test("R10 (header): the session header must match the message, and a malformed header is refused", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  const s2 = sid(2);
  const file = at("projects/p/a.js");
  assertRefused(wc, () => wc.receiveContext(live(s1, 1, file), { headerSession: s2 }), "header names another window");
  assertRefused(wc, () => wc.receiveContext(live(s1, 1, file), { headerSession: "nope" }), "malformed header");
  assertRefused(wc, () => wc.receiveContext({ file, content: "1;\n" }, { headerSession: s1 }), "a legacy-shaped body with a session header");
  assertRefused(wc, () => wc.heartbeat("not-a-session"), "a malformed heartbeat");
  assert.equal(wc.stateForTests().protocol2Seen, false, "nothing marked a protocol-2 window as seen");
  assert.equal(wc.receiveContext(live(s1, 1, file), { headerSession: s1 }).applied, true, "(control: a matching header is fine)");
});

// ======================= Active window: focus details =======================

const FOCUS_TIMES = [
  ["exactly 60 s before arrival: believed", -FOCUS_PAST_MS, -FOCUS_PAST_MS],
  ["60 s + 1 ms before: the arrival time is used", -FOCUS_PAST_MS - 1, 0],
  ["exactly 5 s after arrival: believed", FOCUS_FUTURE_MS, FOCUS_FUTURE_MS],
  ["5 s + 1 ms after: the arrival time is used", FOCUS_FUTURE_MS + 1, 0],
  ["one hour in the future: the arrival time is used", 60 * MINUTE, 0],
  ["no focusAt: the arrival time", undefined, 0],
];

test("a window's focusAt is believed only between 60 s before and 5 s after it arrives", (t) => {
  for (const [label, offset, expected] of FOCUS_TIMES) {
    const { wc, now } = setup(t);
    const s1 = sid(1);
    wc.receiveFocus(focus(s1, 1, true, offset === undefined ? undefined : now() + offset));
    assert.equal(wc.stateForTests().focusFloor, now() + expected, label);
  }
});

test("a window claiming a far-future focus time can't hold on to the active status", (t) => {
  const { wc, at, now, tick } = setup(t);
  const a = sid("A");
  const b = sid("B");
  wc.receiveFocus(focus(a, 1, true, now() + 60 * MINUTE));
  tick(1);
  wc.receiveFocus(focus(b, 1, true));
  wc.receiveContext(live(b, 2, at("projects/b/b.js")));
  assert.equal(wc.activeEditor()?.file, at("projects/b/b.js"), "B's real, later focus wins");
});

test("equal focus times: the later arrival wins", (t) => {
  const { wc, now } = setup(t);
  const a = sid("A");
  const b = sid("B");
  const same = now();
  wc.receiveFocus(focus(a, 1, true, same));
  wc.receiveFocus(focus(b, 1, true, same));
  assert.equal(wc.stateForTests().activeId, b);
});

test("an older window can't steal the active status: a delayed focus-gained event or new context isn't enough", (t) => {
  const { wc, at, tick, now } = setup(t);
  const a = sid("A");
  const b = sid("B");
  const bGainedAt = now();
  tick(100);
  wc.receiveFocus(focus(a, 1, true)); // A gained focus at T0 + 100
  wc.receiveContext(live(a, 2, at("projects/a/a.js")));
  tick(100);
  assert.deepEqual(wc.receiveFocus(focus(b, 1, true, bGainedAt)), { applied: true, activeChanged: false }, "B's focus from before A's arrives late");
  for (let seq = 2; seq < 6; seq++) wc.receiveContext(live(b, seq, at(`projects/b/b${seq}.js`)));
  assert.equal(wc.activeEditor().file, at("projects/a/a.js"), "B's newer messages (higher seq) don't make it active");
  wc.receiveFocus(focus(b, 6, true));
  assert.equal(wc.activeEditor().file, at("projects/b/b5.js"), "(control: a real new focus gain does)");
});

test("focus messages: focused and focusAt are checked, and the old extension can't send focus", (t) => {
  const { wc } = setup(t);
  const s1 = sid(1);
  const cases = [
    ["focused missing", msg(s1, 1, {})],
    ['focused "true"', msg(s1, 1, { focused: "true" })],
    ["focused 1", msg(s1, 1, { focused: 1 })],
    ['focusAt "soon"', msg(s1, 1, { focused: true, focusAt: "soon" })],
    ["focusAt NaN", msg(s1, 1, { focused: true, focusAt: NaN })],
    ["focusAt Infinity", msg(s1, 1, { focused: true, focusAt: Infinity })],
    ["no protocol (the old extension)", { focused: true }],
  ];
  for (const [label, m] of cases) assertRefused(wc, () => wc.receiveFocus(m), label);
});

test("before any focus message, a protocol-2 window isn't active: the state says so, without guessing", (t) => {
  const { wc, at } = setup(t);
  assert.deepEqual(wc.editorState(), { state: "none", source: null, reason: "VS Code hasn't connected" });
  const s1 = sid(1);
  wc.receiveContext(live(s1, 1, at("projects/p/a.js")));
  assert.equal(wc.activeEditor(), null, "a context message alone doesn't make a window active");
  assert.deepEqual(wc.editorState(), { state: "none", source: null, reason: "no VS Code window has focus yet" });
});

// ======================= Sessions: limits and the 60 s rule =======================

test("at most 8 windows: the least recently seen is evicted (an active one leaves no active window), and its old messages stay refused", (t) => {
  const { wc, at, tick } = setup(t);
  const ids = Array.from({ length: MAX_SESSIONS + 1 }, (_, i) => sid(`w${i + 1}`));
  for (const [i, id] of ids.slice(0, MAX_SESSIONS).entries()) {
    tick(1);
    if (i === 1) { // window 2 is the active one, with a file
      wc.receiveFocus(focus(id, 1, true));
      wc.receiveContext(live(id, 5, at("projects/w2/app.js")));
    } else {
      wc.heartbeat(id);
    }
  }
  tick(100);
  wc.heartbeat(ids[0]); // window 1 is seen again, so window 2 is now the least recently seen
  assert.equal(wc.activeEditor().file, at("projects/w2/app.js"));
  tick(1);
  wc.heartbeat(ids[MAX_SESSIONS]); // a 9th window
  const state = wc.stateForTests();
  assert.equal(state.sessions.length, MAX_SESSIONS);
  assert.equal(sessionOf(wc, ids[1]), undefined, "window 2 was evicted");
  assert.ok(sessionOf(wc, ids[0]), "window 1 (seen recently) was kept");
  assert.deepEqual(state.tombstones.find(([id]) => id === ids[1]), [ids[1], 5], "its last seq is remembered");
  assert.equal(state.activeId, null, "it was active: now no window is (no fallback)");
  assert.equal(wc.activeEditor(), null);
  assert.equal(wc.receiveContext(live(ids[1], 5, at("projects/w2/replay.js"))).reason, "stale", "its old messages can't be replayed");
  assert.equal(wc.receiveContext(live(ids[1], 6, at("projects/w2/app.js"))).applied, true, "a newer one revives it");
  assert.equal(wc.stateForTests().sessions.length, MAX_SESSIONS, "and another window was evicted to make room");
});

test("at most 64 tombstones are kept", (t) => {
  const { wc, tick } = setup(t);
  for (let i = 0; i < MAX_SESSIONS + MAX_TOMBSTONES + 10; i++) {
    tick(1);
    wc.heartbeat(sid(`many-${i}`));
  }
  assert.equal(wc.sessions.size, MAX_SESSIONS);
  assert.equal(wc.tombstones.size, MAX_TOMBSTONES);
});

test("the 60 s rule: connected at exactly 60,000 ms of silence, disconnected at 60,001 ms (protocol 2 and the old extension)", (t) => {
  {
    const { wc, at, tick } = setup(t);
    const s1 = sid(1);
    wc.receiveFocus(focus(s1, 1, true));
    wc.receiveContext(live(s1, 2, at("projects/p/a.js")));
    tick(60_000);
    assert.ok(wc.activeEditor(), "60,000 ms: still connected");
    assert.deepEqual(wc.sweep().removed, [], "and the sweep keeps it");
    tick(1);
    assert.equal(wc.activeEditor(), null, "60,001 ms: disconnected");
    assert.deepEqual(wc.sweep().removed, [s1]);
  }
  {
    const { wc, at, tick } = setup(t);
    wc.receiveContext({ file: at("projects/p/a.js"), content: "const LEGACY_MARKER = 1;\n" });
    tick(60_000);
    assert.ok(wc.activeEditor(), "legacy, 60,000 ms: still connected");
    assert.equal(wc.sweep().legacyDisconnected, false);
    tick(1);
    assert.equal(wc.activeEditor(), null, "legacy, 60,001 ms: disconnected");
    assert.equal(wc.sweep().legacyDisconnected, true);
    assert.deepEqual(wc.stateForTests().legacy.editor, { state: "disconnected", updatedAt: T0 + 60_001 });
    assert.doesNotMatch(JSON.stringify(wc.stateForTests()), /LEGACY_MARKER/, "its content isn't kept");
    assert.equal(wc.sweep().legacyDisconnected, false, "(announced once)");
  }
});

test("a heartbeat (any request with the window's header) keeps only that window alive", (t) => {
  const { wc, at, tick } = setup(t);
  const a = sid("A");
  const b = sid("B");
  wc.receiveFocus(focus(a, 1, true));
  wc.receiveContext(live(a, 2, at("projects/a/a.js")));
  wc.heartbeat(b);
  tick(40_000);
  wc.heartbeat(a);
  tick(40_000);
  assert.ok(wc.activeEditor(), "A was seen 40 s ago");
  assert.deepEqual(wc.sweep().removed, [b], "B was silent for 80 s");
});

test("the disconnect time comes from the settings (vscode.disconnectAfterSeconds)", (t) => {
  const { wc, at, tick } = setup(t, { disconnectMs: 5_000 });
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 2, at("projects/p/a.js")));
  tick(5_001);
  assert.equal(wc.activeEditor(), null);
});

// ======================= Editor states and freshness =======================

const SENSITIVE_NAMES = [
  ".env", ".env.local", ".ENV", ".npmrc", ".pypirc", ".netrc", ".git-credentials", "id_rsa", "id_ed25519.pub", "server.pem",
  "tls.key", "cert.p12", "vault.kdbx", "credentials", "credentials.json", "secrets.json", "secret.yaml", "secrets.dev.yml",
  "my-password-notes.txt", ".ssh/config", ".aws/config", ".gnupg/pubring.kbx", ".azure/profile.json", ".kube/config",
];
const SAFE_NAMES = ["app.js", "env.js", "envelope.js", ".envrc", "secrets.js", "keyboard.js", "src/key-handler.ts", "README.md"];

test("files that might contain secrets are refused at the receiving end (protocol 2 and the old extension), and their content is never stored", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 2, at("projects/p/app.js")));
  for (const name of SENSITIVE_NAMES) {
    const file = at(`projects/p/${name}`);
    assert.equal(isSensitivePath(file), true, name);
    assertRefused(wc, () => wc.receiveContext(live(s1, 3, file, { content: "SENSITIVE_CONTENT_MARKER" })), `protocol 2: ${name}`);
    assertRefused(wc, () => wc.receiveContext({ file, content: "SENSITIVE_CONTENT_MARKER" }), `legacy: ${name}`);
  }
  assert.equal(wc.activeEditor().file, at("projects/p/app.js"), "the previous file stays active");
  assert.doesNotMatch(JSON.stringify(wc.stateForTests()), /SENSITIVE_CONTENT_MARKER/);
  for (const name of SAFE_NAMES) assert.equal(isSensitivePath(at(`projects/p/${name}`)), false, `(control) ${name} is an ordinary file`);
});

test("the server's secret-file rule is an exact copy of the extension's (kiritan-vscode/lib.js)", () => {
  const libFile = path.join(here, "..", "..", "kiritan-vscode", "lib.js");
  const source = fs.readFileSync(libFile, "utf8");
  assert.equal(source.match(/const SENSITIVE_FILE = (\/.+\/[a-z]*);/)?.[1], SENSITIVE_FILE.toString());
  assert.equal(source.match(/const SENSITIVE_FOLDER = (\/.+\/[a-z]*);/)?.[1], SENSITIVE_FOLDER.toString());
  const lib = createRequire(import.meta.url)(libFile);
  for (const name of [...SENSITIVE_NAMES, ...SAFE_NAMES]) {
    const fsPath = path.join(os.tmpdir(), "p", ...name.split("/"));
    assert.equal(lib.shareableDocument({ scheme: "file", fsPath, length: 1, maxBytes: 10 }).ok, !isSensitivePath(fsPath), name);
  }
});

test("file paths must be absolute, a sane length and without NUL; anything else is refused and nothing changes", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 2, at("projects/p/app.js")));
  const bad = [
    ["missing", undefined], ["empty", ""], ["a number", 42], ["an object", { path: "x" }], ["relative", "app.js"],
    ["dot-relative", "./app.js"], ["parent-relative", "../app.js"], ["too long", at(`projects/${"x".repeat(MAX_PATH_LENGTH)}.js`)],
    ["with NUL", `${at("projects/p/app.js")}\0.txt`],
  ];
  for (const [label, file] of bad) {
    assertRefused(wc, () => wc.receiveContext(msg(s1, 3, { state: "live", file, content: "x" })), `protocol 2: ${label}`);
    assertRefused(wc, () => wc.receiveContext({ file, content: "x" }), `legacy: ${label}`);
    assert.throws(() => validateFilePath(file), ContextMessageError, label);
  }
  assert.equal(validateFilePath(at("projects/p/../p/app.js")), at("projects/p/app.js"), "a valid path is resolved");
});

test("editor states: only a known state is accepted; 'deleted' comes from exists:false, never from the window naming it", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  for (const state of ["deleted", "disconnected", "LIVE", 1, null]) {
    assertRefused(wc, () => wc.receiveContext(live(s1, 2, at("projects/p/a.js"), { state })), `state ${String(state)}`);
  }
  for (const exists of ["false", 0, null]) {
    assertRefused(wc, () => wc.receiveContext(live(s1, 2, at("projects/p/a.js"), { exists })), `exists ${String(exists)}`);
  }
});

test("a deleted file (exists:false) is never used, and its content isn't kept even when sent", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 2, at("projects/p/a.js"), { exists: true }));
  assert.equal(wc.activeEditor().exists, true);
  assert.equal(wc.receiveContext(live(s1, 3, at("projects/p/a.js"), { exists: false, content: "DELETED_CONTENT_MARKER" })).applied, true);
  assert.equal(wc.activeEditor(), null);
  assert.deepEqual(wc.editorState(), { state: "deleted", source: "protocol-2", reason: null });
  assert.deepEqual(sessionOf(wc, s1).editor, { state: "deleted", file: at("projects/p/a.js"), updatedAt: T0 });
  assert.doesNotMatch(JSON.stringify(wc.stateForTests()), /DELETED_CONTENT_MARKER/);
  wc.receiveContext(live(s1, 4, at("projects/p/a.js"), { exists: true }));
  assert.equal(wc.activeEditor().file, at("projects/p/a.js"), "(control: restored on disk → live again)");
});

test("unshared and no-editor states clear the old file, content, selection and problems; their own path or content is ignored", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 2, at("projects/p/a.js"), {
    content: "const OLD_CONTENT_MARKER = 1; // OLD_SELECTION_MARKER\n",
    selection: { startLine: 1, endLine: 1, text: "OLD_SELECTION_MARKER" },
    diagnostics: [{ line: 1, severity: "error", message: "OLD_PROBLEM_MARKER" }],
  }));
  assert.ok(wc.activeEditor().selection);
  const unshared = wc.receiveContext(msg(s1, 3, { state: "unshared", reason: "not-a-file", file: at("projects/p/.env"), content: "UNSHARED_SENT_MARKER" }));
  assert.equal(unshared.applied, true);
  assert.equal(wc.activeEditor(), null);
  assert.deepEqual(wc.editorState(), { state: "unshared", source: "protocol-2", reason: "not-a-file" });
  assert.deepEqual(sessionOf(wc, s1).editor, { state: "unshared", reason: "not-a-file", updatedAt: T0 });
  assert.doesNotMatch(JSON.stringify(wc.stateForTests()), /OLD_CONTENT_MARKER|OLD_SELECTION_MARKER|OLD_PROBLEM_MARKER|UNSHARED_SENT_MARKER|\.env/);
  wc.receiveContext(msg(s1, 4, { state: "unshared", reason: "<b>made-up</b>" }));
  assert.equal(wc.editorState().reason, "unknown", "an unknown reason is never repeated");
  wc.receiveContext(msg(s1, 5, { state: "none" }));
  assert.deepEqual(wc.editorState(), { state: "none", source: "protocol-2", reason: null });
  assert.equal(wc.activeEditor(), null);
});

test("selection lineage: a selection belongs to one message; a newer state without one drops it, and it never moves to another file", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  // A selection on lines 2–3 of content that really contains it (Step 2 checks that it does).
  const sel = (text) => ({ content: `// line 1\n${text}\n// line 3\n`, selection: { startLine: 2, endLine: 3, text } });
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 2, at("projects/p/a.js"), sel("FIRST_SELECTION")));
  assert.equal(wc.activeEditor().selection.text, "FIRST_SELECTION");
  wc.receiveContext(live(s1, 3, at("projects/p/a.js")));
  assert.equal(wc.activeEditor().selection, null, "same file, newer state without a selection: dropped");
  wc.receiveContext(live(s1, 4, at("projects/p/a.js"), sel("SECOND_SELECTION")));
  wc.receiveContext(live(s1, 5, at("projects/p/b.js")));
  assert.equal(wc.activeEditor().selection, null, "another file: never carried over");
  assert.equal(wc.receiveContext(live(s1, 4, at("projects/p/a.js"), sel("STALE_SELECTION"))).reason, "stale");
  assert.equal(wc.activeEditor().selection, null, "an older message can't bring a selection back");
  assert.doesNotMatch(JSON.stringify(wc.stateForTests()), /FIRST_SELECTION|SECOND_SELECTION|STALE_SELECTION/);
  wc.receiveContext(live(s1, 6, at("projects/p/b.js"), { selection: { startLine: 1, endLine: 1, text: "   " } }));
  assert.equal(wc.activeEditor().selection, null, "a blank selection counts as none");
});

test("unknown fields are dropped, wrong types are cleaned, and too-big content is kept by name only", (t) => {
  const { wc, at } = setup(t, { maxFileKB: 1 });
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 2, at("projects/p/a.js"), {
    content: "// 1\n// 2\n// 3\n// 4\n",
    injected: "UNKNOWN_FIELD_MARKER", language: 42, dirty: "yes", cursor: { line: -3, character: "x" },
    diagnostics: [{ line: 0, message: "no line" }, { line: 4, severity: "fatal", message: "kept", code: 2304 }, "junk"],
    workspaceFolders: ["relative/folder", at("projects/p"), 7],
  }));
  const e = wc.activeEditor();
  assert.deepEqual(Object.keys(e).sort(), ["analysis", "bytes", "content", "cursor", "diagnostics", "dirty", "editorName", "exists", "file", "language", "selection", "state", "updatedAt", "workspaceFolder", "workspaceFolders"]);
  assert.equal(e.language, "");
  assert.equal(e.dirty, true);
  assert.deepEqual(e.cursor, { line: null, character: null });
  assert.deepEqual(e.diagnostics, [{ line: 4, severity: "warning", message: "kept", source: "", code: "2304" }]);
  assert.deepEqual(e.workspaceFolders, [at("projects/p")], "relative and non-string folders are dropped");
  assert.doesNotMatch(JSON.stringify(wc.stateForTests()), /UNKNOWN_FIELD_MARKER/);
  wc.receiveContext(live(s1, 3, at("projects/p/big.js"), { content: "x".repeat(1025) }));
  assert.equal(wc.activeEditor().file, at("projects/p/big.js"));
  assert.equal(wc.activeEditor().content, null, "over maxFileKB: name only");
});

test("workspace folders: at most 10, kept when a message doesn't send them (an unshared file is still in the same workspace)", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  const many = Array.from({ length: 12 }, (_, i) => at(`projects/w${i}`));
  wc.receiveContext(live(s1, 2, at("projects/w0/a.js"), { workspaceFolders: many }));
  assert.deepEqual(wc.knownWorkspaceFolders(), many.slice(0, 10));
  wc.receiveContext(msg(s1, 3, { state: "unshared", reason: "sensitive" }));
  assert.deepEqual(wc.knownWorkspaceFolders(), many.slice(0, 10));
  wc.receiveContext(live(s1, 4, at("projects/w0/a.js"), { workspaceFolders: [] }));
  assert.deepEqual(wc.knownWorkspaceFolders(), [], "an empty list really clears them");
});

// ======================= Terminal runs (D2 foundation) =======================

function activeWindowWithWorkspace(wc, at, id = sid(1), folder = at("projects/shop")) {
  wc.receiveFocus(focus(id, 1, true));
  wc.receiveContext(live(id, 2, path.join(folder, "app.js"), { workspaceFolders: [folder] }));
  return { id, folder, seq: 3 };
}

test("a terminal run is tagged with its window and workspace folder; a failed run from the active workspace is eligible", (t) => {
  const { wc, at } = setup(t);
  const { id, folder } = activeWindowWithWorkspace(wc, at);
  const result = wc.addTerminalRun(run(id, 3, path.join(folder, "src"), 1, "FAILED_OUTPUT"));
  assert.equal(result.applied, true);
  assert.equal(result.run.session, id);
  assert.equal(result.run.workspaceFolder, folder);
  assert.equal(wc.eligibleTerminalRun().output, "FAILED_OUTPUT");
});

test("only FAILED runs are eligible: exit 0, a missing or non-integer exit code never are", (t) => {
  const { wc, at } = setup(t);
  const { id, folder } = activeWindowWithWorkspace(wc, at);
  const cases = [[0, null], [undefined, null], [1.5, null], ["1", null], [-1, -1], [2, 2]];
  let seq = 3;
  for (const [exitCode, expected] of cases) {
    const m = run(id, seq++, folder, exitCode, `EXIT_${String(exitCode)}`);
    if (exitCode === undefined) delete m.exitCode;
    wc.addTerminalRun(m);
    assert.equal(wc.eligibleTerminalRun()?.exitCode ?? null, expected, `exit code ${String(exitCode)}`);
  }
});

test("runs from another window or another workspace are never eligible; a relative cwd never matches", (t) => {
  const { wc, at, tick } = setup(t);
  const { id: a, folder } = activeWindowWithWorkspace(wc, at, sid("A"), at("projects/a"));
  const b = sid("B");
  const bFolder = at("projects/b");
  wc.receiveContext(live(b, 1, path.join(bFolder, "b.js"), { workspaceFolders: [bFolder] }));
  wc.addTerminalRun(run(b, 2, bFolder, 1, "OTHER_WINDOW_OUTPUT"));
  assert.equal(wc.eligibleTerminalRun(), null, "B's run, while A is active");
  wc.addTerminalRun(run(a, 3, at("projects/elsewhere"), 1, "OTHER_FOLDER_OUTPUT"));
  assert.equal(wc.eligibleTerminalRun(), null, "A's run, but outside A's workspace");
  wc.addTerminalRun(run(a, 4, `${folder}-sibling`, 1, "SIBLING_OUTPUT"));
  assert.equal(wc.eligibleTerminalRun(), null, "a folder whose name only starts the same isn't inside");
  const relative = wc.addTerminalRun(run(a, 5, "projects/a", 1, "RELATIVE_OUTPUT"));
  assert.equal(relative.run.cwd, "");
  assert.equal(wc.eligibleTerminalRun(), null, "a relative cwd");
  assert.equal(wc.latestTerminalRun().output, "RELATIVE_OUTPUT", "(the newest run, any window: display only)");
  tick(1);
  wc.receiveFocus(focus(b, 3, true));
  assert.equal(wc.eligibleTerminalRun().output, "OTHER_WINDOW_OUTPUT", "(control: once B is active, B's run is eligible)");
});

test("a window that switches workspace no longer gets its old project's runs", (t) => {
  const { wc, at } = setup(t);
  const { id, folder } = activeWindowWithWorkspace(wc, at);
  wc.addTerminalRun(run(id, 3, folder, 1, "OLD_PROJECT_OUTPUT"));
  assert.ok(wc.eligibleTerminalRun());
  wc.receiveContext(live(id, 4, at("projects/blog/index.js"), { workspaceFolders: [at("projects/blog")] }));
  assert.equal(wc.eligibleTerminalRun(), null);
});

test("runs are kept 10 minutes (then deleted from memory) and at most 3 per window", (t) => {
  const { wc, at, tick } = setup(t);
  const { id, folder } = activeWindowWithWorkspace(wc, at);
  wc.addTerminalRun(run(id, 3, folder, 1, "TEN_MINUTE_OUTPUT"));
  tick(TERMINAL_RETENTION_MS);
  wc.heartbeat(id);
  assert.equal(wc.eligibleTerminalRun()?.output, "TEN_MINUTE_OUTPUT", "exactly 10 minutes: still eligible");
  tick(1);
  assert.equal(wc.eligibleTerminalRun(), null, "10 minutes + 1 ms: not eligible");
  assert.deepEqual(sessionOf(wc, id).terminalRuns, [], "and removed from memory");
  assert.doesNotMatch(JSON.stringify(wc.stateForTests()), /TEN_MINUTE_OUTPUT/);
  for (let i = 1; i <= MAX_TERMINAL_RUNS_PER_SESSION + 1; i++) wc.addTerminalRun(run(id, 3 + i, folder, 1, `RUN_${i}_OUTPUT`));
  const kept = sessionOf(wc, id).terminalRuns.map((r) => r.output);
  assert.deepEqual(kept, ["RUN_2_OUTPUT", "RUN_3_OUTPUT", "RUN_4_OUTPUT"]);
});

test("the sweep also deletes old runs from windows that aren't active", (t) => {
  const { wc, at, tick } = setup(t);
  activeWindowWithWorkspace(wc, at, sid("A"), at("projects/a"));
  const b = sid("B");
  wc.addTerminalRun(run(b, 1, at("projects/b"), 1, "INACTIVE_WINDOW_OUTPUT"));
  for (let i = 0; i < 11; i++) {
    tick(MINUTE);
    wc.heartbeat(b);
    wc.heartbeat(sid("A"));
  }
  wc.sweep();
  assert.doesNotMatch(JSON.stringify(wc.stateForTests()), /INACTIVE_WINDOW_OUTPUT/);
});

test("terminal messages: a protocol-2 run needs a command; the old extension's empty run is ignored; output and command are capped", (t) => {
  const { wc, at } = setup(t);
  const { id, folder } = activeWindowWithWorkspace(wc, at);
  assertRefused(wc, () => wc.addTerminalRun(run(id, 3, folder, 1, "x", "")), "protocol 2, empty command");
  const legacy = new WorkContext({ root: at(""), now: () => T0 });
  assert.deepEqual(legacy.addTerminalRun({ commandLine: "", cwd: folder, exitCode: 1 }), { applied: false, reason: "empty" });
  const long = wc.addTerminalRun(run(id, 3, folder, 1, `${"a".repeat(7000)}END`, "c".repeat(600)));
  assert.equal(long.run.output.length, 6000);
  assert.ok(long.run.output.endsWith("END"), "the END of the output is kept (where errors are)");
  assert.equal(long.run.commandLine.length, 500);
});

// ======================= D1: the last file saved this session =======================

test("D1: a save in lessons/ or projects/ is remembered; anywhere else, a missing file or a secret file is not", (t) => {
  const { wc, at, write, root } = setup(t);
  const lesson = write("lessons/01/hello.js");
  assert.equal(wc.noteSaved(lesson), true);
  assert.equal(wc.lastSavedFile(), lesson);
  const sibling = `${root}-sibling`;
  fs.mkdirSync(path.join(sibling, "lessons"), { recursive: true });
  t.after(() => fs.rmSync(sibling, { recursive: true, force: true }));
  fs.writeFileSync(path.join(sibling, "lessons", "x.js"), "1;\n");
  const refused = [
    ["the mentor app itself", write("mentor/core.js")],
    ["the CODE_HERO folder itself", write("notes.js")],
    ["a folder that only starts like CODE_HERO", path.join(sibling, "lessons", "x.js")],
    ["outside CODE_HERO", path.join(os.tmpdir(), "elsewhere.js")],
    ["a file that doesn't exist", at("projects/p/missing.js")],
    ["a secret file", write("projects/p/.env", "GREETING=hi\n")],
    ["a relative path", "lessons/01/hello.js"],
    ["not a string", 42],
  ];
  for (const [label, file] of refused) {
    assert.equal(wc.noteSaved(file), false, label);
    assert.equal(wc.lastSavedFile(), lesson, `${label}: the remembered file is unchanged`);
  }
  const project = write("projects/shop/server.js");
  wc.noteSaved(project);
  assert.equal(wc.lastSavedFile(), project, "(control: a newer save in projects/ replaces it)");
});

test("D1: never the newest file on disk: with nothing saved there's no file, and newer files don't replace the saved one", (t) => {
  const { wc, write } = setup(t);
  write("lessons/01/newest.js");
  write("lessons/_e2e-vscode-leftover/hello.js");
  assert.equal(wc.lastSavedFile(), null, "nothing saved this session: nothing, whatever is on disk");
  const saved = write("lessons/02/saved.js");
  wc.noteSaved(saved);
  const later = write("lessons/03/even-newer.js");
  const future = new Date(Date.now() + 60 * MINUTE);
  fs.utimesSync(later, future, future);
  assert.equal(wc.lastSavedFile(), saved);
});

test("D1: deleted or renamed → forgotten (checked again when used); a delete event for a file that still exists changes nothing", (t) => {
  const { wc, write, at } = setup(t);
  const file = write("lessons/01/hello.js");
  wc.noteSaved(file);
  wc.noteDeleted(at("lessons/01/other.js"));
  assert.equal(wc.lastSavedFile(), file, "another file's event");
  wc.noteDeleted(file);
  assert.equal(wc.lastSavedFile(), file, "the event came, but the file is still there");
  fs.renameSync(file, at("lessons/01/renamed.js"));
  assert.equal(wc.lastSavedFile(), null, "renamed without any event: the check when used catches it");
  assert.equal(wc.stateForTests().lastSaved, null, "and it is forgotten, not just hidden");
  const again = write("lessons/01/again.js");
  wc.noteSaved(again);
  fs.rmSync(again);
  wc.noteDeleted(again);
  assert.equal(wc.stateForTests().lastSaved, null, "the delete event forgets it right away");
  assert.equal(wc.lastSavedFile(), null, "the renamed file is not picked up by itself");
});

test("D1: a restart (a new WorkContext) remembers nothing, and clearSaved forgets it", (t) => {
  const { wc, write, root } = setup(t);
  const file = write("lessons/01/hello.js");
  wc.noteSaved(file);
  assert.equal(new WorkContext({ root, now: () => T0 }).lastSavedFile(), null, "restart: nothing");
  wc.clearSaved();
  assert.equal(wc.lastSavedFile(), null);
});

// ======================= The old extension (C1: legacy isolation) =======================

test("L1: while no protocol-2 window has connected, the old extension's context is used (arrival order)", (t) => {
  const { wc, at } = setup(t);
  assert.deepEqual(wc.receiveContext({ file: at("projects/p/a.js"), content: "1;\n" }), { applied: true, affectsActive: true });
  assert.deepEqual(wc.receiveContext({ file: at("projects/p/b.js"), content: "2;\n" }), { applied: true, affectsActive: true });
  assert.equal(wc.activeEditor().file, at("projects/p/b.js"));
  assert.equal(wc.activeEditor().exists, null, "the old extension can't say whether the file exists");
  assert.deepEqual(wc.editorState(), { state: "live", source: "legacy", reason: null });
  assert.deepEqual(wc.legacyStatus(), { seen: true, connected: true, blocked: false, allowed: false });
});

test("L2: once a protocol-2 window has connected, the old extension is never used again, even after that window disconnects", (t) => {
  const { wc, at, tick } = setup(t);
  wc.receiveContext({ file: at("projects/p/legacy.js"), content: "1;\n", workspaceFolders: [at("projects/p")] });
  wc.addTerminalRun({ commandLine: "node legacy.js", cwd: at("projects/p"), exitCode: 1, output: "LEGACY_RUN" });
  assert.ok(wc.eligibleTerminalRun(), "(L1: its failed run counts too)");
  const s1 = sid(1);
  wc.heartbeat(s1); // a protocol-2 window connects (no focus yet)
  assert.equal(wc.activeEditor(), null, "the legacy editor from before is no longer used");
  assert.equal(wc.eligibleTerminalRun(), null, "nor its terminal run");
  assert.deepEqual(wc.receiveContext({ file: at("projects/p/legacy2.js"), content: "2;\n" }), { applied: false, reason: "legacy-blocked", affectsActive: false });
  assert.deepEqual(wc.addTerminalRun({ commandLine: "node x.js", cwd: at("projects/p"), exitCode: 1 }), { applied: false, reason: "legacy-blocked" });
  assert.deepEqual(wc.legacyStatus(), { seen: true, connected: true, blocked: true, allowed: false }, "still seen (the inspector can say so)");
  tick(MINUTE + 1);
  wc.sweep();
  assert.equal(wc.stateForTests().sessions.length, 0, "the protocol-2 window is gone");
  assert.equal(wc.receiveContext({ file: at("projects/p/legacy3.js"), content: "3;\n" }).reason, "legacy-blocked", "still blocked");
  assert.equal(wc.activeEditor(), null);
  assert.deepEqual(wc.knownWorkspaceFolders(), [], "its workspace isn't used either");
});

test("L3: the old extension is used again only after the explicit choice, or after a restart", (t) => {
  const { wc, at, root } = setup(t);
  wc.heartbeat(sid(1));
  assert.equal(wc.receiveContext({ file: at("projects/p/a.js"), content: "1;\n" }).reason, "legacy-blocked");
  wc.allowLegacy();
  assert.deepEqual(wc.receiveContext({ file: at("projects/p/a.js"), content: "1;\n" }), { applied: true, affectsActive: true });
  assert.equal(wc.activeEditor().file, at("projects/p/a.js"));
  assert.equal(wc.legacyStatus().allowed, true);
  const restarted = new WorkContext({ root, now: () => T0 });
  assert.equal(restarted.receiveContext({ file: at("projects/p/b.js"), content: "2;\n" }).applied, true, "restart: legacy works again");
});

test("simulateConnection (the old editorConnected setter) only changes the connection of the window that counts", (t) => {
  const { wc, at } = setup(t);
  wc.receiveContext({ file: at("projects/p/a.js"), content: "1;\n" });
  wc.simulateConnection(false);
  assert.equal(wc.activeEditor(), null);
  wc.simulateConnection(true);
  assert.equal(wc.activeEditor().file, at("projects/p/a.js"));
});

// ======================= In memory only =======================

test("WorkContext never writes or logs: its only own file-system call is existsSync (since M2 Step 3, file contents come through the reader core passes in, which reads inside CODE_HERO only)", () => {
  const source = fs.readFileSync(path.join(here, "..", "workcontext.js"), "utf8");
  const fsCalls = new Set([...source.matchAll(/\bfs\.(\w+)/g)].map((m) => m[1]));
  assert.deepEqual([...fsCalls], ["existsSync"]);
  assert.doesNotMatch(source, /console\.|process\.std|appendFile|writeFile/);
});

test("a whole busy session leaves nothing on disk", (t) => {
  const { wc, at, root, tick } = setup(t);
  const listing = () => fs.readdirSync(root, { recursive: true }).sort();
  const before = listing();
  const { id, folder } = activeWindowWithWorkspace(wc, at);
  for (let seq = 3; seq < 40; seq++) {
    tick(1000);
    if (seq % 3 === 0) wc.addTerminalRun(run(id, seq, folder, 1, "DISK_MARKER"));
    else wc.receiveContext(live(id, seq, path.join(folder, `f${seq}.js`), { content: "const DISK_MARKER = 1;\n" }));
  }
  wc.sweep();
  assert.deepEqual(listing(), before);
});

// ======================= M2 Step 2: provenance of a shared file =======================

test("Step 2 provenance: a live message needs the file:// URI of exactly its path, and content that matches its SHA-256 and size (table; nothing changes)", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  const file = at("projects/p/app.js");
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 2, at("projects/p/accepted.js")));
  const cases = [
    ["no URI", { uri: undefined }],
    ["the URI of another file", { uri: pathToFileURL(at("projects/p/other.js")).href }],
    ["an http URI", { uri: "https://example.com/app.js" }],
    ["an untitled document's URI", { uri: "untitled:Untitled-1" }],
    ["a malformed URI", { uri: "file://%%%" }],
    ["no contentHash", { contentHash: undefined }],
    ["a contentHash of other content", { contentHash: hashOf("something else") }],
    ["an uppercase contentHash", { contentHash: hashOf("// app\n").toUpperCase() }],
    ["no size", { bytes: undefined }],
    ["a wrong size", { bytes: 3 }],
    ["a negative size", { bytes: -1 }],
    ["content that isn't text", { content: 42 }],
  ];
  for (const [label, over] of cases) {
    const m = live(s1, 3, file, { content: "// app\n" });
    for (const [k, v] of Object.entries(over)) { if (v === undefined) delete m[k]; else m[k] = v; }
    assertRefused(wc, () => wc.receiveContext(m), label);
  }
  assert.equal(wc.activeEditor().file, at("projects/p/accepted.js"));
  assert.equal(wc.receiveContext(live(s1, 3, file, { content: "// app\n" })).applied, true, "(control: a consistent message is accepted)");
});

test("Step 2 provenance: VS Code's own URI form (lower-case drive, ':' as %3A) names the same file", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  const file = at("projects/p/app.js");
  const forward = file.replace(/\\/g, "/");
  const vscodeStyle = `file:///${forward[0].toLowerCase()}%3A${encodeURI(forward.slice(2))}`; // what vscode.Uri.toString() gives
  wc.receiveFocus(focus(s1, 1, true));
  assert.equal(wc.receiveContext(live(s1, 2, file, { uri: vscodeStyle })).applied, true);
  assert.equal(wc.activeEditor().file, file);
});

test("Step 2 lineage: the selection and cursor must be inside the content; problems past its end are dropped (not refused)", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  const file = at("projects/p/app.js");
  const content = "const a = 1;\nconst b = 2;\n"; // 3 lines (the last one empty)
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 2, at("projects/p/accepted.js")));
  for (const [label, over] of [
    ["a selection that isn't in the content", { selection: { startLine: 1, endLine: 1, text: "SELECTION_FROM_ANOTHER_FILE" } }],
    ["a selection past the last line", { selection: { startLine: 2, endLine: 9, text: "const b" } }],
    ["a cursor past the last line", { cursor: { line: 9, character: 1 } }],
  ]) assertRefused(wc, () => wc.receiveContext(live(s1, 3, file, { content, ...over })), label);
  const ok = wc.receiveContext(live(s1, 3, file, {
    content,
    selection: { startLine: 2, endLine: 2, text: "const b" },
    cursor: { line: 3, character: 1 },
    diagnostics: [{ line: 2, severity: "error", message: "kept" }, { line: 7, severity: "error", message: "STALE_PROBLEM past the end" }],
  }));
  assert.equal(ok.applied, true);
  assert.deepEqual(wc.activeEditor().diagnostics.map((d) => d.message), ["kept"], "the problem past the end was dropped");
  assert.equal(wc.activeEditor().selection.text, "const b");
});

test("Step 2: content too big to send (null) is shared by name and size only; a deleted file needs only its path and URI", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  assert.equal(wc.receiveContext(live(s1, 2, at("projects/p/big.js"), { content: null, bytes: 999_999 })).applied, true);
  assert.equal(wc.activeEditor().content, null);
  assert.equal(wc.activeEditor().bytes, 999_999);
  assertRefused(wc, () => wc.receiveContext(live(s1, 3, at("projects/p/big.js"), { content: null, bytes: undefined })), "no size");
  const gone = msg(s1, 3, { state: "live", file: at("projects/p/gone.js"), uri: pathToFileURL(at("projects/p/gone.js")).href, exists: false });
  assert.equal(wc.receiveContext(gone).applied, true);
  assert.equal(wc.editorState().state, "deleted");
  assertRefused(wc, () => wc.receiveContext(msg(s1, 4, { state: "live", file: at("projects/p/gone.js"), exists: false })), "a deleted file without its URI");
});

test("Step 2: workspace folders that claim too much are dropped (a drive, your home, a secret folder); the file's own folder is recorded", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  const project = at("projects/p");
  const claims = [path.parse(project).root, os.homedir(), path.join(os.homedir(), ".ssh"), path.join(os.homedir(), ".aws", "x"), project];
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 2, path.join(project, "src", "app.js"), { workspaceFolders: claims }));
  assert.deepEqual(wc.knownWorkspaceFolders(), [project], "only the real project folder is kept");
  assert.equal(wc.activeEditor().workspaceFolder, project);
  wc.addTerminalRun(run(s1, 3, path.join(os.homedir(), "Desktop"), 1, "HOME_RUN"));
  assert.equal(wc.eligibleTerminalRun(), null, "a run elsewhere in your home doesn't become eligible through a home-folder claim");
  wc.receiveContext(live(s1, 4, at("outside/file.js")));
  assert.equal(wc.activeEditor().workspaceFolder, null, "a file outside the reported folders is recorded as such");
});

test("Step 2: paused sharing is an unshared state (reason 'paused'): the previous file is forgotten", (t) => {
  const { wc, at } = setup(t);
  const s1 = sid(1);
  wc.receiveFocus(focus(s1, 1, true));
  wc.receiveContext(live(s1, 2, at("projects/p/a.js"), { content: "const PAUSED_BEFORE_MARKER = 1;\n" }));
  wc.receiveContext(msg(s1, 3, { state: "unshared", reason: "paused" }));
  assert.deepEqual(wc.editorState(), { state: "unshared", source: "protocol-2", reason: "paused" });
  assert.equal(wc.activeEditor(), null);
  assert.doesNotMatch(JSON.stringify(wc.stateForTests()), /PAUSED_BEFORE_MARKER/);
});

test("Step 2: the old extension's messages still need no URI or hash (legacy is unchanged until M3)", (t) => {
  const { wc, at } = setup(t);
  assert.equal(wc.receiveContext({ file: at("projects/p/a.js"), content: "1;\n" }).applied, true);
  assert.equal(wc.activeEditor().file, at("projects/p/a.js"));
});
