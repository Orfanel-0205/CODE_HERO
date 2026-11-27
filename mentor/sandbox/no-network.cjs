// Kiritan's sandbox preload (M0 Step 4). Loaded with `node --require` before the code being run.
//
// ACCIDENT PREVENTION ONLY. This is NOT network isolation and NOT a security boundary.
// Node 24's permission model (--permission) limits files, programs and workers, but NOT the network,
// and it doesn't stop signals to other processes. This file blocks the usual ways in from JavaScript:
//   - network modules: net, http, https, http2, tls, dgram, dns (both require() and import)
//   - fetch, WebSocket and EventSource
//   - the inspector (debugger), process._debugProcess / _debugEnd
//   - signals to OTHER processes (process.kill / process._kill): measured on 2026-11-28, sandboxed code could
//     otherwise signal any process, including Kiritan itself (its parent)
//   - adding module hooks or loading built-ins another way (which would undo the blocks above)
// Determined malicious code may still find a way: only an OS-level boundary (tier T3) would stop it.
"use strict";

const Module = require("node:module");

const BLOCKED = new Map([
  ["net", "the network"], ["http", "the network"], ["https", "the network"], ["http2", "the network"],
  ["tls", "the network"], ["dgram", "the network"], ["dns", "the network"], ["dns/promises", "the network"],
  ["inspector", "the debugger"], ["inspector/promises", "the debugger"],
]);

function blocked(what) {
  const err = new Error(`Kiritan's sandbox blocked this: ${what}. Code in the sandbox can't use the network, debug or signal other processes.`);
  err.code = "ERR_KIRITAN_SANDBOX_BLOCKED";
  return err;
}

const lock = (object, name, value) => Object.defineProperty(object, name, { value, writable: false, configurable: false, enumerable: false });
const nameOf = (specifier) => String(specifier).replace(/^node:/, "");

// 1. Built-in network modules, for require() and import (Node 24: registerHooks runs in this thread).
Module.registerHooks({
  resolve(specifier, context, nextResolve) {
    const what = BLOCKED.get(nameOf(specifier));
    if (what) throw blocked(`loading "${specifier}" (${what})`);
    return nextResolve(specifier, context);
  },
});

// 2. No more hooks after ours: a later hook could resolve "node:net" itself and undo the block above.
lock(Module, "registerHooks", () => { throw blocked("adding module hooks"); });
lock(Module, "register", () => { throw blocked("adding module hooks"); });

// 3. Other ways to reach a built-in module without the hooks.
const getBuiltinModule = process.getBuiltinModule?.bind(process);
if (getBuiltinModule) {
  lock(process, "getBuiltinModule", (id) => {
    const what = BLOCKED.get(nameOf(id));
    if (what) throw blocked(`loading "${id}" (${what})`);
    return getBuiltinModule(id);
  });
}

// 4. Network globals.
for (const name of ["fetch", "WebSocket", "EventSource"]) {
  if (name in globalThis) lock(globalThis, name, function () { throw blocked(`${name} (the network)`); });
}

// 5. Debugging other processes, and signals to them. process.kill() calls process._kill(), so guarding
//    _kill covers both; the original stays only in this closure.
const ownPid = process.pid;
const originalKill = process._kill;
lock(process, "_kill", function (pid, signal) {
  if (Number(pid) !== ownPid) throw blocked("signalling another process");
  return Reflect.apply(originalKill, process, [pid, signal]);
});
for (const name of ["_debugProcess", "_debugEnd"]) {
  if (name in process) lock(process, name, () => { throw blocked("debugging a process"); });
}

// ESM `import { registerHooks } from "node:module"` must see the locked versions too.
Module.syncBuiltinESMExports();
