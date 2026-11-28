// Test-wide network guard (M1 Step 2). `npm test` loads it into EVERY test process (node --test --import ...).
// Automated tests must never reach a real provider or the internet: no real API calls, no quota, no cost. They use
// fake servers on 127.0.0.1. So any TCP connection to a non-local address is:
//   1. refused: the socket fails like a real network error, before any DNS lookup or byte is sent, and
//   2. turned into a FAILED TEST, even when the code under test catches the error and falls back (Kiritan is built to
//      fall back to Ollama quietly, so a refusal alone could go unnoticed): an uncaught error is raised on purpose.
// Covers everything built on net.Socket: http, https, fetch (undici), WebSocket, http2, tls. Not covered (no test uses
// them): UDP (dgram), and lookups made directly with node:dns. Child processes are separate programs; the sandbox
// keeps the ones Kiritan runs off the network.

import net from "node:net";
import os from "node:os";

const STATE = Symbol.for("kiritan.testNetworkGuard");
const LOCAL_NAMES = new Set(["localhost", "::1", "0:0:0:0:0:0:0:1"]);

/** This machine's own network addresses right now (read on every check: Wi-Fi can reconnect during a run). */
function ownAddresses() {
  return new Set(Object.values(os.networkInterfaces()).flat().filter(Boolean).map((a) => a.address.toLowerCase()));
}

/**
 * True for THIS machine only: localhost, 127.x.x.x, ::1 (and ::ffff:127.x.x.x), or one of this machine's own network
 * addresses. A connection to your own address is delivered inside the machine and never goes out to the network;
 * the bridge test needs it to prove the bridge does NOT answer there. Another device's address is never local.
 */
export function isLocalHost(host) {
  const h = String(host ?? "localhost").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || LOCAL_NAMES.has(h) || h.endsWith(".localhost")) return true;
  const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  const ip = mapped ? mapped[1] : h;
  if (net.isIPv4(ip) && ip.startsWith("127.")) return true;
  return net.isIP(ip) !== 0 && ownAddresses().has(ip);
}

// Socket.connect() is called as (options[, cb]), (port[, host][, cb]), (path[, cb]), or with net.connect()'s
// already-normalized [options, cb] array.
function targetOf(args) {
  let first = args[0];
  if (Array.isArray(first)) first = first[0];
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
    return { host: typeof args[1] === "string" ? args[1] : "localhost", port: first };
  }
  if (typeof first === "string") return { pipe: first }; // a named pipe or unix socket: local by definition
  if (first && typeof first === "object") {
    return first.path ? { pipe: first.path } : { host: first.host ?? first.hostname ?? "localhost", port: first.port };
  }
  return { host: "localhost" };
}

function install() {
  if (globalThis[STATE]) return globalThis[STATE];
  const state = { installed: true, blocked: [], expecting: 0 };
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function connectThroughGuard(...args) {
    const target = targetOf(args);
    if (target.pipe || isLocalHost(target.host)) return original.apply(this, args);
    const where = `${target.host}:${target.port ?? "?"}`;
    state.blocked.push(where);
    const err = Object.assign(
      new Error(`Network guard: a test tried to connect to ${where}. Automated tests may only use fake servers on this machine (127.0.0.1): no real API calls, no quota, no cost.`),
      { code: "KIRITAN_TEST_NETWORK_BLOCKED" },
    );
    if (!state.expecting) process.nextTick(() => { throw err; }); // fails the test even if the code catches the error
    process.nextTick(() => this.destroy(err));                     // the request itself fails like a network error
    return this;
  };
  globalThis[STATE] = state;
  return state;
}

export const networkGuard = install();

/** For the guard's own tests: run fn while a refusal is EXPECTED (it's still refused, but doesn't fail the test). */
export async function expectBlocked(fn) {
  networkGuard.expecting++;
  try {
    return await fn();
  } finally {
    networkGuard.expecting--;
  }
}
