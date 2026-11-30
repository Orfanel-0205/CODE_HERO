// M2 Step 1: the race suite (R1–R10) and legacy isolation (L1–L3) over real HTTP, through the bridge.
// Each request is awaited before the next one is sent (a fixed delivery order), and WorkContext runs on a fake clock
// (deps.now), so nothing depends on timers or timing luck. The extension doesn't send protocol 2 yet (Step 2): these
// tests send exactly what it will send, with the X-Kiritan-Session header.

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { startBridge } from "../bridge.js";
import { startFakeOllama, lastUserMessage } from "./helpers/fake-ollama.js";
import { makeMentor, waitFor } from "./helpers/mentor-setup.js";

let fake;
test.before(async () => { fake = await startFakeOllama(); });
test.after(async () => { await fake.close(); });

const MINUTE = 60_000;
const sid = (name) => crypto.createHash("md5").update(`kiritan-bridge-session-${name}`).digest("hex");

async function setup(t) {
  let clock = Date.now();
  const ctx = await makeMentor(t, fake, {}, { now: () => clock });
  const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-wcb-"));
  const bridge = await startBridge(ctx.mentor, { file: path.join(bridgeDir, "bridge.json") });
  t.after(async () => {
    await bridge.close();
    fs.rmSync(bridgeDir, { recursive: true, force: true });
  });

  // One request; `raw` sends the body text exactly as given (for values JSON.stringify can't produce, like 1e400).
  const call = ({ method = "POST", route, body, raw, session }) => new Promise((resolve, reject) => {
    const data = raw !== undefined ? Buffer.from(raw) : body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: "127.0.0.1", port: bridge.port, path: route, method,
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}),
        ...(session === undefined ? {} : { "X-Kiritan-Session": session }),
      },
    }, (res) => {
      let text = "";
      res.on("data", (c) => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on("error", reject);
    req.end(data ?? undefined);
  });
  const at = (rel) => path.join(ctx.root, ...rel.split("/"));
  // Since M2 Step 2 a live message carries its provenance (file:// URI, SHA-256 and size of the final content).
  const context = (session, seq, file, fields = {}) => {
    const content = Object.hasOwn(fields, "content") ? fields.content : `// CONTENT_OF_${path.basename(file)}\n`;
    const proof = typeof content === "string" ? { contentHash: crypto.createHash("sha256").update(content, "utf8").digest("hex"), bytes: Buffer.byteLength(content, "utf8") } : { bytes: 0 };
    return call({ route: "/context", session, body: { protocol: 2, session, seq, state: "live", file, uri: pathToFileURL(path.resolve(file)).href, content, ...proof, ...fields } });
  };
  const focus = (session, seq, focused, focusAt) => call({ route: "/focus", session, body: { protocol: 2, session, seq, focused, ...(focusAt === undefined ? {} : { focusAt }) } });
  const terminal = (session, seq, cwd, exitCode, output) => call({ route: "/terminal", session, body: { protocol: 2, session, seq, commandLine: "node app.js", cwd, exitCode, output } });
  const health = (session) => call({ method: "GET", route: "/health", session });
  const legacy = (file, fields = {}) => call({ route: "/context", body: { file, content: "legacy();\n", ...fields } });
  const state = () => {
    ctx.mentor.sweepEditors(); // the same sweep the 2 s timer runs, so a timer tick can't change the state between two snapshots
    return ctx.mentor.workContext.stateForTests();
  };
  const lastPrompt = () => lastUserMessage(fake.requests.filter((r) => r.path === "/api/chat").at(-1).body);
  const askAndWait = async (question) => {
    const before = ctx.done().length;
    ctx.mentor.ask(question);
    await waitFor(() => ctx.done().length === before + 1, 15000, "the answer");
  };
  return { ...ctx, bridge, call, at, context, focus, terminal, health, legacy, state, lastPrompt, askAndWait, tick: (ms) => { clock += ms; } };
}

const OK = (applied, reason) => ({ ok: true, applied, ...(reason ? { reason } : {}) });

// ======================= R1–R10 over HTTP =======================

test("bridge R1–R3: 42 then 41 → 41 stale (the active context stays 42); 42 again → stale; 43 → applied", async (t) => {
  const { mentor, at, context, focus, state } = await setup(t);
  const s1 = sid(1);
  assert.deepEqual((await focus(s1, 1, true)).body, OK(true));
  assert.deepEqual(await context(s1, 42, at("projects/p/file42.js")), { status: 200, body: OK(true) });
  const before = state();
  assert.deepEqual(await context(s1, 41, at("projects/p/file41.js")), { status: 200, body: OK(false, "stale") }, "R1");
  assert.equal(mentor.activeEditor().file, at("projects/p/file42.js"));
  assert.deepEqual(state(), before, "R1: nothing changed");
  assert.deepEqual((await context(s1, 42, at("projects/p/file42.js"))).body, OK(false, "stale"), "R2");
  assert.deepEqual(state(), before, "R2: processed once");
  assert.deepEqual((await context(s1, 43, at("projects/p/file43.js"))).body, OK(true), "R3");
  assert.equal(mentor.activeEditor().file, at("projects/p/file43.js"));
});

test("bridge R4: a malformed seq → 400 on /context, /focus and /terminal, and the state is unchanged", async (t) => {
  const { mentor, bridge, at, call, focus, context, state } = await setup(t);
  const s1 = sid(1);
  await focus(s1, 1, true);
  await context(s1, 10, at("projects/p/accepted.js"));
  const before = state();
  const contextsBefore = bridge.stats.contexts.length;
  const seqs = ["", "null", "0", "-1", "41.5", '"42"', "9007199254740992", `"${"9".repeat(400)}"`, "1e400", "true", "[42]", "{}"];
  const bodies = {
    "/context": `"state":"live","file":${JSON.stringify(at("projects/p/other.js"))},"content":"x"`,
    "/focus": `"focused":true`,
    "/terminal": `"commandLine":"node x.js","cwd":${JSON.stringify(at("projects/p"))},"exitCode":1,"output":"boom"`,
  };
  for (const [route, rest] of Object.entries(bodies)) {
    for (const seq of seqs) {
      const raw = `{"protocol":2,"session":"${s1}",${seq === "" ? "" : `"seq":${seq},`}${rest}}`;
      const res = await call({ route, session: s1, raw });
      assert.equal(res.status, 400, `${route} with seq ${seq || "missing"}`);
      assert.deepEqual(Object.keys(res.body), ["error"]);
    }
  }
  assert.deepEqual(state(), before);
  assert.equal(mentor.activeEditor().file, at("projects/p/accepted.js"));
  assert.equal(bridge.stats.contexts.length, contextsBefore, "refused contexts aren't recorded as received context");
  assert.ok(bridge.stats.byStatus[400] >= seqs.length * 3, "(but every refused request is counted)");
});

test("bridge R5: S1 at 10 active; S2 seq 1 gains focus; S1's 11 updates only S1; S1's 5 is stale", async (t) => {
  const { mentor, at, context, focus, state, tick } = await setup(t);
  const s1 = sid(1);
  const s2 = sid(2);
  await focus(s1, 9, true);
  await context(s1, 10, at("projects/one/a.js"));
  tick(1000);
  assert.deepEqual((await focus(s2, 1, true)).body, OK(true));
  await context(s2, 2, at("projects/two/b.js"));
  assert.equal(mentor.activeEditor().file, at("projects/two/b.js"));
  assert.deepEqual((await context(s1, 11, at("projects/one/c.js"))).body, OK(true));
  assert.equal(mentor.activeEditor().file, at("projects/two/b.js"), "S1's 11 doesn't touch the active context");
  assert.equal(state().sessions.find((s) => s.id === s1).editor.file, at("projects/one/c.js"));
  assert.deepEqual((await context(s1, 5, at("projects/one/old.js"))).body, OK(false, "stale"));
});

test("bridge R6: the same session id restarting at seq 1 is stale (also after the window was removed)", async (t) => {
  const { mentor, at, context, focus, tick } = await setup(t);
  const s1 = sid(1);
  await focus(s1, 1, true);
  await context(s1, 10, at("projects/p/a.js"));
  assert.deepEqual((await context(s1, 1, at("projects/p/replayed.js"))).body, OK(false, "stale"));
  tick(MINUTE + 1);
  mentor.sweepEditors();
  assert.deepEqual((await context(s1, 1, at("projects/p/replayed.js"))).body, OK(false, "stale"));
  assert.deepEqual((await context(sid("new"), 1, at("projects/p/fresh.js"))).body, OK(true), "a new id starts at 1");
});

test("bridge R7: A gains at 1000, B at 2000, B delivered first → B; A loses focus → B; B loses focus → still B", async (t) => {
  const { mentor, at, context, focus, tick } = await setup(t);
  const a = sid("A");
  const b = sid("B");
  const base = mentor.workContext.now();
  tick(2500);
  await context(a, 1, at("projects/a/a.js"));
  await context(b, 1, at("projects/b/b.js"));
  await focus(b, 2, true, base + 2000);
  await focus(a, 2, true, base + 1000);
  assert.equal(mentor.activeEditor().file, at("projects/b/b.js"));
  await focus(a, 3, false);
  assert.equal(mentor.activeEditor().file, at("projects/b/b.js"));
  await focus(b, 3, false);
  assert.equal(mentor.activeEditor().file, at("projects/b/b.js"), "clicking into Kiritan keeps B");
});

test("bridge R8: unshared (42) before an older .js context (41) → stays unshared", async (t) => {
  const { mentor, at, call, context, focus } = await setup(t);
  const s1 = sid(1);
  await focus(s1, 1, true);
  assert.deepEqual((await call({ route: "/context", session: s1, body: { protocol: 2, session: s1, seq: 42, state: "unshared", reason: "sensitive" } })).body, OK(true));
  assert.deepEqual((await context(s1, 41, at("projects/p/older.js"))).body, OK(false, "stale"));
  assert.equal(mentor.activeEditor(), null);
  assert.equal(mentor.editorSummary().state, "unshared");
});

test("bridge R9: the active window goes silent → no active window, no fallback to the other window, until one reports focus", async (t) => {
  const { mentor, events, at, context, focus, health, tick, lastPrompt, askAndWait } = await setup(t);
  const a = sid("A");
  const b = sid("B");
  await focus(b, 1, true);
  await context(b, 2, at("projects/b/b.js"), { content: "const B_WINDOW_MARKER = 1;\n" });
  tick(100);
  await focus(a, 1, true);
  await context(a, 2, at("projects/a/a.js"), { content: "const A_WINDOW_MARKER = 1;\n" });
  assert.equal(mentor.activeEditor().file, at("projects/a/a.js"));
  for (let i = 0; i < 3; i++) {
    tick(20_001);
    assert.equal((await health(b)).status, 200); // only B's heartbeats arrive
  }
  mentor.sweepEditors();
  assert.equal(mentor.activeEditor(), null);
  assert.equal(mentor.editorConnected, false);
  await askAndWait("what does this do?");
  assert.doesNotMatch(lastPrompt(), /A_WINDOW_MARKER|B_WINDOW_MARKER/, "neither window's file goes with the question");
  await focus(b, 3, true);
  assert.equal(mentor.activeEditor().file, at("projects/b/b.js"), "B reported focus: now it's active");
  const connection = events.filter((e) => e.type === "editor-connection").map((e) => e.data.connected);
  assert.deepEqual(connection, [true, false, true], "the window is told: connected, disconnected, connected");
});

test("bridge R10: a malformed session (header or body), a header/body mismatch or an unknown protocol → 400, and nothing changes", async (t) => {
  const { at, call, state } = await setup(t);
  const s1 = sid(1);
  const s2 = sid(2);
  const file = at("projects/p/a.js");
  const before = state();
  const cases = [
    ["a malformed header on /health", { method: "GET", route: "/health", session: "not-a-session" }],
    ["a malformed header on /events", { method: "GET", route: "/events?after=0", session: "A".repeat(32) }],
    ["a malformed session in the body", { route: "/context", session: s1, body: { protocol: 2, session: "xyz", seq: 1, file, content: "x" } }],
    ["header and body name different windows", { route: "/context", session: s2, body: { protocol: 2, session: s1, seq: 1, file, content: "x" } }],
    ["an unknown protocol", { route: "/context", session: s1, body: { protocol: 3, session: s1, seq: 1, file, content: "x" } }],
    ["seq + session without protocol", { route: "/context", body: { session: s1, seq: 1, file, content: "x" } }],
    ["a legacy-shaped body with a session header", { route: "/context", session: s1, body: { file, content: "x" } }],
    ["focus from the old extension", { route: "/focus", body: { focused: true } }],
    ["a protocol-2 run without a command", { route: "/terminal", session: s1, body: { protocol: 2, session: s1, seq: 1, commandLine: "", cwd: file, exitCode: 1 } }],
  ];
  for (const [label, request] of cases) {
    const res = await call(request);
    assert.equal(res.status, 400, label);
    assert.deepEqual(state(), before, `${label}: nothing changed`);
  }
  assert.equal(before.protocol2Seen, false);
});

// ======================= The receiving boundary =======================

test("bridge: a refused message with a valid session header creates no window, and so doesn't block the old extension", async (t) => {
  const { mentor, at, call, legacy, state } = await setup(t);
  const s1 = sid(1);
  const before = state();
  const res = await call({ route: "/context", session: s1, body: { protocol: 2, session: s1, seq: "1", state: "live", file: at("projects/p/a.js"), content: "x" } });
  assert.equal(res.status, 400);
  assert.deepEqual(state(), before);
  assert.equal(state().protocol2Seen, false);
  assert.deepEqual((await legacy(at("projects/p/legacy.js"))).body, OK(true), "the old extension still works");
  assert.equal(mentor.activeEditor().file, at("projects/p/legacy.js"));
});

test("bridge: protocol 2 can't send a secret file or a relative path either (400), and their content is never stored", async (t) => {
  const { mentor, at, context, focus, state } = await setup(t);
  const s1 = sid(1);
  await focus(s1, 1, true);
  await context(s1, 2, at("projects/shop/app.js"));
  const before = state();
  for (const file of [at("projects/shop/.env"), at("projects/shop/.env.local"), at("projects/shop/config/secrets.json"), at("projects/.ssh/id_ed25519"), "relative.js", "./app.js"]) {
    const res = await context(s1, 3, file, { content: "SECRET_FILE_CONTENT_MARKER" });
    assert.equal(res.status, 400, file);
  }
  assert.deepEqual(state(), before);
  assert.equal(mentor.activeEditor().file, at("projects/shop/app.js"));
  assert.doesNotMatch(JSON.stringify(state()), /SECRET_FILE_CONTENT_MARKER/);
});

test("bridge: a deleted file (exists:false) is never the active file; unshared and none clear it", async (t) => {
  const { mentor, at, call, context, focus } = await setup(t);
  const s1 = sid(1);
  await focus(s1, 1, true);
  await context(s1, 2, at("projects/p/a.js"), { exists: false, content: "DELETED_MARKER" });
  assert.equal(mentor.activeEditor(), null);
  assert.equal(mentor.editorSummary().state, "deleted");
  await context(s1, 3, at("projects/p/a.js"), { exists: true });
  assert.ok(mentor.activeEditor());
  await call({ route: "/context", session: s1, body: { protocol: 2, session: s1, seq: 4, state: "none" } });
  assert.equal(mentor.activeEditor(), null);
  assert.equal(mentor.editorSummary().state, "none");
});

// ======================= Terminal runs (D2) =======================

test("bridge D2: a typed question attaches only the active window's failed run from its own workspace; stale runs are ignored", async (t) => {
  const { mentor, at, context, focus, terminal, health, lastPrompt, askAndWait, tick } = await setup(t);
  mentor.state.autoReview = false; // so a failed run isn't explained by itself (not what this test is about)
  const a = sid("A");
  const b = sid("B");
  await context(b, 1, at("projects/b/b.js"), { workspaceFolders: [at("projects/b")] });
  await focus(b, 2, true);
  tick(10);
  await focus(a, 1, true);
  await context(a, 2, at("projects/a/a.js"), { workspaceFolders: [at("projects/a")] });
  assert.deepEqual((await terminal(b, 3, at("projects/b"), 1, "B_WINDOW_FAILURE")).body, OK(true));
  await askAndWait("why does it fail?");
  assert.doesNotMatch(lastPrompt(), /B_WINDOW_FAILURE|My last terminal command/, "another window's run is not attached");
  await terminal(a, 3, at("projects/a"), 0, "A_SUCCESS");
  await askAndWait("why does it fail?");
  assert.doesNotMatch(lastPrompt(), /A_SUCCESS|My last terminal command/, "a run that succeeded is not attached");
  await terminal(a, 4, at("projects/a/src"), 1, "A_FAILURE");
  assert.deepEqual((await terminal(a, 4, at("projects/a"), 1, "A_REPLAYED")).body, OK(false, "stale"));
  await askAndWait("why does it fail?");
  assert.match(lastPrompt(), /A_FAILURE/, "(control: the active window's failed run is attached)");
  assert.doesNotMatch(lastPrompt(), /A_REPLAYED/);
  // Ten minutes pass while A stays connected (its heartbeats), so only the 10-minute rule can drop the run.
  for (let i = 0; i < 10; i++) {
    tick(MINUTE);
    await health(a);
  }
  assert.match(mentor.terminalFacts(), /A_FAILURE/, "exactly 10 minutes: still attached");
  tick(1);
  assert.ok(mentor.activeEditor(), "(A is still the connected, active window)");
  await askAndWait("why does it fail?");
  assert.doesNotMatch(lastPrompt(), /A_FAILURE|My last terminal command/, "10 minutes + 1 ms: not attached");
});

// ======================= Legacy isolation (C1) over HTTP =======================

test("bridge L1–L3: the old extension works until a protocol-2 window connects; then never again (even after it leaves) until the explicit choice", async (t) => {
  const { mentor, at, health, legacy, tick } = await setup(t);
  assert.deepEqual((await legacy(at("projects/p/a.js"))).body, OK(true), "L1");
  assert.equal(mentor.activeEditor().file, at("projects/p/a.js"));
  assert.equal((await health(sid(1))).status, 200); // a protocol-2 window's heartbeat
  assert.equal(mentor.activeEditor(), null, "L2: the legacy editor stops counting");
  assert.deepEqual((await legacy(at("projects/p/b.js"))).body, OK(false, "legacy-blocked"));
  tick(MINUTE + 1);
  mentor.sweepEditors();
  assert.deepEqual((await legacy(at("projects/p/c.js"))).body, OK(false, "legacy-blocked"), "L2: still blocked after the window left");
  assert.equal(mentor.activeEditor(), null);
  mentor.workContext.allowLegacy();
  assert.deepEqual((await legacy(at("projects/p/d.js"))).body, OK(true), "L3: after the explicit choice");
  assert.equal(mentor.activeEditor().file, at("projects/p/d.js"));
});
