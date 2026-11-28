// M1 Step 2: the test-wide network guard (tests/helpers/network-guard.mjs) really is on in `npm test`, refuses every
// non-local connection, and FAILS a test that makes one even when the code swallows the error.
// Safe even if the guard were broken: it only ever aims at addresses that can't reach anyone (203.0.113.x is a
// documentation-only range, and .invalid names never resolve), never at a real provider.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { networkGuard, expectBlocked, isLocalHost } from "./helpers/network-guard.mjs";

const GUARD = path.join(import.meta.dirname, "helpers", "network-guard.mjs");
const NOWHERE = "203.0.113.10"; // TEST-NET-3 (RFC 5737): reserved for documentation, never routed

test("the guard is loaded into this test process by npm test (--import), not only by this file", () => {
  assert.ok(process.execArgv.some((a) => a.includes("network-guard")), `npm test must pass --import ./tests/helpers/network-guard.mjs (execArgv: ${process.execArgv.join(" ")})`);
  assert.equal(globalThis[Symbol.for("kiritan.testNetworkGuard")], networkGuard);
});

test("local means this machine only", () => {
  for (const host of ["localhost", "LOCALHOST", "127.0.0.1", "127.8.9.10", "::1", "[::1]", "::ffff:127.0.0.1", "app.localhost", undefined]) {
    assert.equal(isLocalHost(host), true, String(host));
  }
  const own = new Set(Object.values(os.networkInterfaces()).flat().filter(Boolean).map((a) => a.address));
  for (const host of ["10.0.0.1", "192.168.1.20", NOWHERE, "0.0.0.0", "::ffff:10.0.0.1", "example.invalid", "localhost.example.invalid", "api.groq.com"].filter((h) => !own.has(h))) {
    assert.equal(isLocalHost(host), false, host);
  }
});

test("this machine's OWN network address is local (the bridge test proves the bridge refuses it); a neighbor's isn't", (t) => {
  const mine = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal).map((a) => a.address);
  if (!mine.length) return t.skip("this machine has no network address right now");
  const own = new Set(mine);
  for (const address of mine) {
    assert.equal(isLocalHost(address), true, `${address} is this machine`);
    const parts = address.split(".").map(Number);
    for (let last = 1; last < 255; last++) {
      const neighbor = [...parts.slice(0, 3), last].join(".");
      if (!own.has(neighbor)) {
        assert.equal(isLocalHost(neighbor), false, `${neighbor} would be another device on the same network`);
        break;
      }
    }
  }
});

test("fetch to a non-local address is refused before anything is sent", async () => {
  const before = networkGuard.blocked.length;
  await expectBlocked(() => assert.rejects(fetch(`http://${NOWHERE}:8080/`, { signal: AbortSignal.timeout(5000) }),
    (err) => err.cause?.code === "KIRITAN_TEST_NETWORK_BLOCKED"));
  assert.deepEqual(networkGuard.blocked.slice(before), [`${NOWHERE}:8080`]);
});

test("http.get to a non-local name is refused too (before any DNS lookup)", async () => {
  const before = networkGuard.blocked.length;
  await expectBlocked(() => new Promise((resolve, reject) => {
    const req = http.get("http://kiritan-guard-test.invalid/", () => reject(new Error("it connected?!")));
    req.on("error", (err) => (err.code === "KIRITAN_TEST_NETWORK_BLOCKED" ? resolve() : reject(err)));
  }));
  assert.deepEqual(networkGuard.blocked.slice(before), ["kiritan-guard-test.invalid:80"]);
});

test("fake servers on this machine still work (127.0.0.1 and localhost)", async (t) => {
  const server = http.createServer((req, res) => res.end("fake"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "fake");
  assert.equal(await (await fetch(`http://localhost:${port}/`)).text(), "fake");
});

test("a test that SWALLOWS the refusal still fails (Kiritan falls back quietly, so a refusal alone isn't enough)", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-guard-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "swallow.test.mjs");
  fs.writeFileSync(file, [
    'import test from "node:test";',
    "test(\"code that catches every network error\", async () => {",
    `  try { await fetch("http://${NOWHERE}:8080/"); } catch { /* falls back quietly, like Kiritan does */ }`,
    "});",
    "",
  ].join("\n"));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // a fresh test run, not a child of this one
  const run = spawnSync(process.execPath, ["--test", "--import", pathToFileURL(GUARD).href, file], { env, encoding: "utf8", timeout: 30000 });
  const out = `${run.stdout}\n${run.stderr}`;
  assert.notEqual(run.status, 0, `that run must fail:\n${out}`);
  assert.match(out, /Network guard: a test tried to connect to 203\.0\.113\.10:8080/);
});
