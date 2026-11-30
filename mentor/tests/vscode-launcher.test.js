// The portable test VS Code launcher (tests/e2e/vscode-instance.mjs) and the metadata-only monitor of your normal
// VS Code (tests/e2e/normal-vscode.mjs). Nothing is launched: fake portable copies in the temp folder, a fake spawn
// that pretends to be VS Code (it creates argv.json in the right place, the wrong place, or not at all), a fake kill
// and a fake signature check. Only the last test reads the REAL portable copy (read-only, skipped if not installed).

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  PORTABLE_ROOT, EXTENSION_DIR, IsolationError, normalVSCodeLocations, verifyPortableCopy, isolatedEnv, buildLaunchPlan,
  checkLaunchPlan, startTestVSCode,
} from "./e2e/vscode-instance.mjs";
import { snapshotNormalVSCode, compareNormalVSCode, watchNormalVSCode, normalPaths } from "./e2e/normal-vscode.mjs";
import { PINNED, TARGET_ROOT, MARKER_FILE } from "../scripts/setup-vscode-test.mjs";

const LAUNCHER = path.join(import.meta.dirname, "e2e", "vscode-instance.mjs");
const MONITOR = path.join(import.meta.dirname, "e2e", "normal-vscode.mjs");
const SUITE = path.join(import.meta.dirname, "e2e", "vscode.e2e.mjs");
const HOME = os.homedir();
const INSTALLED_DIR = path.join(process.env.LOCALAPPDATA, "Programs", "Microsoft VS Code");
const GOOD_SIG = () => ({ status: "Valid", subject: "CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US" });
const GOOD_PRODUCT = { version: PINNED.version, commit: PINNED.commit, quality: "stable" };
const VERSIONED = PINNED.commit.slice(0, 10);
const GOOD_CMD = `@echo off\r\nsetlocal\r\nset VSCODE_DEV=\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~dp0..\\Code.exe" "%~dp0..\\${VERSIONED}\\resources\\app\\out\\cli.js" %*\r\nendlocal\r\n`;
const codeOnly = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/.*$/gm, "");

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A fake portable copy (never run): Code.exe stand-in, code.cmd, product.json, data/, marker. */
function fakeCopy(t, over = {}) {
  const o = { exe: true, data: true, product: GOOD_PRODUCT, marker: { version: PINNED.version, commit: PINNED.commit }, cmd: GOOD_CMD, ...over };
  const root = path.join(tempDir(t, "kiritan-vltest-"), PINNED.version);
  fs.mkdirSync(path.join(root, "bin"), { recursive: true });
  if (o.exe) fs.writeFileSync(path.join(root, "Code.exe"), "a stand-in, never run");
  fs.writeFileSync(path.join(root, "bin", "code.cmd"), o.cmd);
  const productFile = path.join(root, VERSIONED, "resources", "app", "product.json");
  fs.mkdirSync(path.dirname(productFile), { recursive: true });
  fs.writeFileSync(productFile, JSON.stringify(o.product));
  if (o.data) fs.mkdirSync(path.join(root, "data"));
  if (o.marker) fs.writeFileSync(path.join(root, MARKER_FILE), JSON.stringify(o.marker));
  return root;
}

/** A fake VS Code process: after a moment it creates argv.json in its portable folder (or elsewhere, or nowhere). */
function fakeSpawn({ argv = "portable", exitEarly = false } = {}) {
  const calls = [];
  const spawn = (exe, args, options) => {
    calls.push({ exe, args, env: options.env });
    const proc = new EventEmitter();
    proc.pid = 4242;
    setTimeout(() => {
      if (argv === "portable") fs.writeFileSync(path.join(options.env.VSCODE_PORTABLE, "argv.json"), "{}");
      if (argv === "home") {
        fs.mkdirSync(path.join(options.env.USERPROFILE, ".vscode"), { recursive: true });
        fs.writeFileSync(path.join(options.env.USERPROFILE, ".vscode", "argv.json"), "{}");
      }
      if (exitEarly) proc.emit("exit", 1);
    }, 20);
    return proc;
  };
  return { spawn, calls };
}

function launchDeps(t, root, extra = {}) {
  const tmpRoot = tempDir(t, "kiritan-vlruns-");
  const kills = [];
  return {
    tmpRoot,
    kills,
    bridgeFile: path.join(tmpRoot, "test-app", "bridge.json"),
    deps: { portableRoot: root, expectedRoot: root, signature: GOOD_SIG, kill: (pid) => kills.push(pid), argvTimeoutMs: 400, pollMs: 10, tmpRoot, ...extra },
  };
}
const runFolders = (tmpRoot) => fs.readdirSync(tmpRoot).filter((n) => n.startsWith("kiritan-e2e-vscode-"));

// ---------------- The portable copy ----------------

test("verifyPortableCopy accepts a complete copy: marker, product.json without \"target\", data folder, own code command, Microsoft signature", (t) => {
  const root = fakeCopy(t);
  const copy = verifyPortableCopy(root, { expectedRoot: root, signature: GOOD_SIG });
  assert.deepEqual(copy, { root, exe: path.join(root, "Code.exe"), cli: path.join(root, "bin", "code.cmd") });
});

for (const [label, over, expected] of [
  ["a missing Code.exe", { exe: false }, /isn't installed/],
  ["\"target\" in product.json (an installer build)", { product: { ...GOOD_PRODUCT, target: "user" } }, /installer build/],
  ["another commit in product.json", { product: { ...GOOD_PRODUCT, commit: "0".repeat(40) } }, /names commit/],
  ["another version in product.json", { product: { ...GOOD_PRODUCT, version: "1.147.0" } }, /names version/],
  ["a marker for another version", { marker: { version: "1.147.0", commit: PINNED.commit } }, /installed for/],
  ["no marker (not installed by the setup)", { marker: null }, /missing or unreadable/],
  ["no data folder", { data: false }, /data folder/],
  ["a code command that starts another Code.exe", { cmd: `@echo off\r\n"${INSTALLED_DIR}\\Code.exe" "%~dp0..\\cli.js" %*\r\n` }, /doesn't start this copy/],
]) {
  test(`verifyPortableCopy refuses ${label} (nothing is started)`, (t) => {
    const root = fakeCopy(t, over);
    assert.throws(() => verifyPortableCopy(root, { expectedRoot: root, signature: GOOD_SIG }), (err) => err instanceof IsolationError && expected.test(err.message));
  });
}

test("verifyPortableCopy refuses a copy whose Code.exe isn't validly signed by Microsoft", (t) => {
  const root = fakeCopy(t);
  for (const sig of [{ status: "NotSigned", subject: "" }, { status: "Valid", subject: "CN=Evil Corp, O=Evil Corp" }, { status: "HashMismatch", subject: GOOD_SIG().subject }]) {
    assert.throws(() => verifyPortableCopy(root, { expectedRoot: root, signature: () => sig }), IsolationError, sig.status);
  }
});

test("a wrong path refuses launch: anything but PORTABLE_ROOT (the default), your installed VS Code, or a junction", (t) => {
  const root = fakeCopy(t);
  assert.throws(() => verifyPortableCopy(root, { signature: GOOD_SIG }), /must be the portable copy in/, "the default accepts only PORTABLE_ROOT");
  assert.throws(() => verifyPortableCopy(INSTALLED_DIR, { expectedRoot: INSTALLED_DIR, signature: GOOD_SIG }), /part of your normal VS Code/);
  assert.throws(() => verifyPortableCopy(path.join(HOME, ".vscode"), { expectedRoot: path.join(HOME, ".vscode"), signature: GOOD_SIG }), /part of your normal VS Code/);
  const jump = path.join(path.dirname(root), "jump");
  fs.symlinkSync(root, jump, "junction");
  assert.throws(() => verifyPortableCopy(jump, { expectedRoot: jump, signature: GOOD_SIG }), /link or junction/);
  assert.equal(PORTABLE_ROOT, path.join(TARGET_ROOT, PINNED.version), "the only program is the setup's copy");
});

// ---------------- The launch plan: paths and environment ----------------

function planFor(t, envBase = process.env) {
  const root = fakeCopy(t);
  const copy = verifyPortableCopy(root, { expectedRoot: root, signature: GOOD_SIG });
  const tmpRoot = tempDir(t, "kiritan-vlplan-");
  const base = path.join(tmpRoot, "kiritan-e2e-vscode-test");
  const workspace = path.join(tmpRoot, "workspace");
  const bridgeFile = path.join(tmpRoot, "test-app", "bridge.json");
  return { copy, tmpRoot, plan: buildLaunchPlan({ copy, base, workspace, files: [path.join(workspace, "other.js")], bridgeFile, env: envBase }) };
}

test("the child's environment is isolated: no inherited VS Code/Electron variables, this run's portable folder and home, the TEST bridge", (t) => {
  const inherited = {
    Path: "C:\\Windows\\System32", SystemRoot: "C:\\Windows",
    VSCODE_IPC_HOOK_CLI: "\\\\.\\pipe\\your-window", VSCODE_PID: "1234", vscode_git_askpass_node: "x", VSCODE_PORTABLE: "C:\\elsewhere",
    ELECTRON_RUN_AS_NODE: "1", Electron_No_Attach_Console: "1",
    USERPROFILE: HOME, HOME, HOMEDRIVE: "C:", HOMEPATH: "\\Users\\you", KIRITAN_BRIDGE_FILE: path.join(HOME, ".code-hero", "bridge.json"),
  };
  const { plan } = planFor(t, inherited);
  const env = plan.env;
  assert.deepEqual(Object.keys(env).filter((k) => /^(vscode_|electron_)/i.test(k)), ["VSCODE_PORTABLE"]);
  assert.equal(env.VSCODE_PORTABLE, plan.dirs.portable, "never the inherited value");
  assert.equal(env.USERPROFILE, plan.dirs.home);
  assert.equal(env.HOME, plan.dirs.home);
  assert.equal(`${env.HOMEDRIVE}${env.HOMEPATH}`, plan.dirs.home);
  assert.notEqual(env.KIRITAN_BRIDGE_FILE, inherited.KIRITAN_BRIDGE_FILE);
  assert.equal(env.Path, inherited.Path);
  assert.equal(env.SystemRoot, inherited.SystemRoot);
  assert.equal(isolatedEnv({ dirs: plan.dirs, bridgeFile: "x", base: { userprofile: HOME } }).userprofile, undefined, "names are matched without case");
});

test("every data path is inside this run's temp folder, and the plan passes the checks", (t) => {
  const { copy, tmpRoot, plan } = planFor(t);
  for (const key of ["portable", "user", "extensions", "home"]) {
    assert.ok(plan.dirs[key].startsWith(`${plan.dirs.base}${path.sep}`), key);
    for (const loc of normalVSCodeLocations()) assert.ok(!plan.dirs[key].toLowerCase().startsWith(loc.toLowerCase()), `${key} not in ${loc}`);
  }
  assert.ok(plan.args.includes(`--extensionDevelopmentPath=${EXTENSION_DIR}`));
  assert.equal(checkLaunchPlan(plan, { copy, tmpRoot }), true);
});

test("checkLaunchPlan refuses every way the plan could reach your normal VS Code (table; nothing is started)", (t) => {
  const { copy, tmpRoot, plan } = planFor(t);
  const setArg = (p, flag, value) => { p.args[p.args.indexOf(flag) + 1] = value; };
  const cases = [
    ["the installed Code.exe", (p) => { p.exe = path.join(INSTALLED_DIR, "Code.exe"); }, /portable copy's Code\.exe/],
    ["the installed code command", (p) => { p.cli = path.join(INSTALLED_DIR, "bin", "code.cmd"); }, /code command/],
    ["your real profile as --user-data-dir", (p) => { setArg(p, "--user-data-dir", path.join(process.env.APPDATA, "Code")); }, /user-data-dir/],
    ["your real extensions folder", (p) => { setArg(p, "--extensions-dir", path.join(HOME, ".vscode", "extensions")); }, /extensions-dir/],
    ["VSCODE_PORTABLE = your real .vscode", (p) => { p.env.VSCODE_PORTABLE = path.join(HOME, ".vscode"); }, /VSCODE_PORTABLE/],
    ["USERPROFILE = your real home", (p) => { p.env.USERPROFILE = HOME; }, /USERPROFILE/],
    ["no HOME", (p) => { delete p.env.HOME; }, /HOME isn't/],
    ["HOMEDRIVE/HOMEPATH = your real home", (p) => { p.env.HOMEPATH = HOME.slice(2); }, /HOMEDRIVE/],
    ["an inherited ELECTRON_RUN_AS_NODE", (p) => { p.env.ELECTRON_RUN_AS_NODE = "1"; }, /inherited/],
    ["an inherited VSCODE_IPC_HOOK_CLI", (p) => { p.env.VSCODE_IPC_HOOK_CLI = "\\\\.\\pipe\\x"; }, /inherited/],
    ["your real bridge file", (p) => { p.env.KIRITAN_BRIDGE_FILE = path.join(HOME, ".code-hero", "bridge.json"); }, /bridge/i],
    ["a relative bridge file", (p) => { p.env.KIRITAN_BRIDGE_FILE = "bridge.json"; }, /bridge/i],
    ["a run folder outside the temp folder", (p) => { p.dirs.base = path.join(TARGET_ROOT, "run"); }, /inside the temp folder/],
    ["a data folder outside the run folder", (p) => { p.dirs.home = path.join(tmpRoot, "elsewhere"); p.env.USERPROFILE = p.env.HOME = p.dirs.home; }, /isn't inside this run's folder/],
    ["two data folders the same", (p) => { p.dirs.home = p.dirs.user; }, /the same/],
    ["a workspace inside your .vscode", (p) => { p.workspace = path.join(HOME, ".vscode", "x"); }, /workspace/],
    ["the extension not loaded from source", (p) => { p.args = p.args.filter((a) => !a.startsWith("--extensionDevelopmentPath=")); }, /from source/],
  ];
  for (const [label, mutate, expected] of cases) {
    const tampered = structuredClone(plan);
    mutate(tampered);
    assert.throws(() => checkLaunchPlan(tampered, { copy, tmpRoot }), (err) => err instanceof IsolationError && expected.test(err.message), label);
  }
});

// ---------------- Starting: isolation confirmed at runtime, or the instance is killed ----------------

test("startTestVSCode starts only the copy, and accepts the run once argv.json appears in THIS run's portable folder", async (t) => {
  const root = fakeCopy(t);
  const { deps, kills, tmpRoot, bridgeFile } = launchDeps(t, root);
  const fake = fakeSpawn();
  const vscode = await startTestVSCode({ workspace: path.join(tmpRoot, "ws"), files: [], bridgeFile }, { ...deps, spawn: fake.spawn });
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].exe, path.join(root, "Code.exe"));
  assert.equal(fake.calls[0].env.VSCODE_PORTABLE, vscode.dirs.portable);
  assert.equal(vscode.argvFile, path.join(vscode.dirs.portable, "argv.json"));
  assert.ok(fs.existsSync(path.join(vscode.dirs.portable, "tmp")), "VS Code's temp folder is inside the run too");
  const settings = JSON.parse(fs.readFileSync(path.join(vscode.dirs.user, "User", "settings.json"), "utf8"));
  assert.equal(settings["update.mode"], "none");
  vscode.close();
  assert.deepEqual(kills, [4242], "the process tree is killed");
  assert.deepEqual(runFolders(tmpRoot), [], "the run folder is removed");
});

for (const [label, spawnOptions, expected] of [
  ["argv.json never appears", { argv: "none" }, /no argv\.json appeared/],
  ["argv.json appears only in the HOME .vscode (not the portable folder)", { argv: "home" }, /no argv\.json appeared/],
  ["VS Code exits before creating argv.json", { argv: "none", exitEarly: true }, /exited before/],
]) {
  test(`fail closed: ${label} → the run fails, the instance is killed and its folder removed`, async (t) => {
    const root = fakeCopy(t);
    const { deps, kills, tmpRoot, bridgeFile } = launchDeps(t, root);
    const fake = fakeSpawn(spawnOptions);
    await assert.rejects(startTestVSCode({ workspace: path.join(tmpRoot, "ws"), bridgeFile }, { ...deps, spawn: fake.spawn }), (err) => err instanceof IsolationError && expected.test(err.message));
    assert.equal(fake.calls.length, 1);
    if (!spawnOptions.exitEarly) assert.deepEqual(kills, [4242]);
    assert.deepEqual(runFolders(tmpRoot), []);
  });
}

test("a refused copy or a missing bridge file: nothing is started and no run folder is created", async (t) => {
  const root = fakeCopy(t, { product: { ...GOOD_PRODUCT, target: "user" } });
  const { deps, tmpRoot, bridgeFile } = launchDeps(t, root);
  const fake = fakeSpawn();
  await assert.rejects(startTestVSCode({ workspace: path.join(tmpRoot, "ws"), bridgeFile }, { ...deps, spawn: fake.spawn }), /installer build/);
  await assert.rejects(startTestVSCode({ workspace: path.join(tmpRoot, "ws"), bridgeFile: "bridge.json" }, { ...deps, spawn: fake.spawn }), /bridge file/);
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(runFolders(tmpRoot), []);
});

test("cleanup kills the process tree first, then removes the run folder, retrying while Windows still holds it", async (t) => {
  const root = fakeCopy(t);
  const order = [];
  let failures = 0;
  const { deps, tmpRoot, bridgeFile } = launchDeps(t, root, {
    kill: (pid) => order.push(`kill ${pid}`),
    rm: (dir) => { if (failures++ < 2) { order.push("rm busy"); throw Object.assign(new Error("EBUSY"), { code: "EBUSY" }); } order.push("rm ok"); fs.rmSync(dir, { recursive: true, force: true }); },
    pause: (ms) => order.push(`pause ${ms}`),
  });
  const vscode = await startTestVSCode({ workspace: path.join(tmpRoot, "ws"), bridgeFile }, { ...deps, spawn: fakeSpawn().spawn });
  vscode.close();
  assert.deepEqual(order, ["kill 4242", "rm busy", "pause 200", "rm busy", "pause 200", "rm ok"]);
  assert.deepEqual(runFolders(tmpRoot), []);
});

// ---------------- The code itself ----------------

test("the launcher's code: one program (the copy), no installed-VS-Code path except in the deny list, and the suite overrides nothing", () => {
  const code = codeOnly(fs.readFileSync(LAUNCHER, "utf8"));
  assert.deepEqual(code.match(/\bspawn\(/g), ["spawn("], "one place creates the VS Code process");
  assert.match(code, /spawn\(plan\.exe, plan\.args, \{ env: plan\.env/, "with the checked plan's program, arguments and environment");
  assert.deepEqual([...code.matchAll(/execFileSync\((\w+)/g)].map((m) => m[1]).sort(), ["CMD_EXE", "TASKKILL_EXE"]);
  assert.equal((code.match(/Microsoft VS Code/g) ?? []).length, 3, "only in normalVSCodeLocations (user + two system installs)");
  assert.doesNotMatch(code, /Programs", "Microsoft VS Code", "Code\.exe|testVSCodeEnv\(\)/, "no path to the installed Code.exe, no old environment helper");
  const suite = codeOnly(fs.readFileSync(SUITE, "utf8"));
  assert.match(suite, /await startTestVSCode\(\{ workspace: fixtureDir, files: \[other\], bridgeFile: app\.bridgeFile \}\)/, "the suite passes no test overrides");
});

// ---------------- The metadata-only monitor ----------------

function fakeNormal(t) {
  const base = tempDir(t, "kiritan-vlnormal-");
  const home = path.join(base, "home");
  const appData = path.join(base, "AppData", "Roaming");
  const paths = normalPaths({ home, env: { APPDATA: appData } });
  fs.mkdirSync(path.join(paths.extensions, "someone.ext-1.0.0"), { recursive: true });
  fs.writeFileSync(paths.argv, "CONTENT-THAT-MUST-NEVER-BE-READ");
  fs.mkdirSync(paths.profile, { recursive: true });
  fs.mkdirSync(paths.jumpLists, { recursive: true });
  fs.writeFileSync(path.join(paths.recent, "personal-notes.docx.lnk"), "x");
  fs.writeFileSync(path.join(paths.recent, "_e2e-vscode-old1.lnk"), "x");
  return { paths, fixturePattern: /^(hello\.js|other\.js|_e2e-vscode-[0-9a-z]+)\.lnk$/i };
}

test("the monitor keeps metadata only: argv.json's size and time (never its content); only fixture-named Recent items", (t) => {
  const { paths, fixturePattern } = fakeNormal(t);
  const snap = snapshotNormalVSCode({ fixturePattern, paths });
  assert.deepEqual(Object.keys(snap.argv), ["size", "mtimeMs"]);
  assert.equal(snap.argv.size, "CONTENT-THAT-MUST-NEVER-BE-READ".length);
  assert.doesNotMatch(JSON.stringify(snap), /CONTENT-THAT-MUST-NEVER-BE-READ|personal-notes/);
  assert.equal(snap.recentFixture.length, 1, "your other Recent items aren't even listed");
  assert.deepEqual(compareNormalVSCode(snap, snapshotNormalVSCode({ fixturePattern, paths })), {}, "(control: nothing changed)");
  fs.writeFileSync(path.join(paths.recent, "hello.js.lnk"), "x");
  fs.writeFileSync(path.join(paths.jumpLists, "abc.customDestinations-ms"), "x");
  const diffs = compareNormalVSCode(snap, snapshotNormalVSCode({ fixturePattern, paths }));
  assert.deepEqual(Object.keys(diffs).sort(), ["jumpLists", "recentFixture"]);
  assert.match(diffs.recentFixture.added[0], /^hello\.js\.lnk /);
});

test("the monitor's watcher reports changes in .vscode and fixture-named Recent items", async (t) => {
  const { paths, fixturePattern } = fakeNormal(t);
  const watch = watchNormalVSCode({ fixturePattern, paths });
  t.after(() => watch.stop());
  assert.deepEqual(watch.problems, []);
  fs.writeFileSync(path.join(paths.dotVSCode, "new-file.txt"), "x");
  fs.writeFileSync(path.join(paths.recent, "other.js.lnk"), "x");
  fs.writeFileSync(path.join(paths.recent, "unrelated.txt.lnk"), "x");
  for (let i = 0; i < 100 && (!watch.events.dotVSCode.length || !watch.events.recentFixture.length); i++) await new Promise((r) => setTimeout(r, 20));
  const { events } = watch.stop();
  assert.ok(events.dotVSCode.some((e) => e.endsWith("new-file.txt")));
  assert.ok(events.recentFixture.every((e) => /other\.js\.lnk$/.test(e)) && events.recentFixture.length >= 1, "only fixture names are recorded");
});

test("the monitor's code never reads file contents (stat, readdir and watch only)", () => {
  const code = codeOnly(fs.readFileSync(MONITOR, "utf8"));
  assert.doesNotMatch(code, /\b(readFileSync|readFile|openSync|open|createReadStream|readSync)\s*\(/);
  assert.match(code, /fs\.statSync\(/);
});

// ---------------- The real copy (read-only) ----------------

test("the installed portable copy passes the launch checks (read-only: files, marker, product.json, Microsoft signature)", { skip: !fs.existsSync(path.join(PORTABLE_ROOT, "Code.exe")) && "the portable copy isn't installed (npm run setup:vscode-test -- --yes)" }, () => {
  const copy = verifyPortableCopy();
  assert.equal(copy.exe, path.join(PORTABLE_ROOT, "Code.exe"));
});
