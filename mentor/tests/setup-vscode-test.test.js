// The portable-VS-Code setup (scripts/setup-vscode-test.mjs), tested WITHOUT downloading or starting anything:
// a fake Microsoft update server (fetchImpl), small ZIPs built here in memory, and fake system tools (runTool) that
// record what would have been started. Everything is written inside the system temp folder. The network guard
// (npm test) would fail any real connection.

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import {
  PINNED, SYSTEM_TOOLS, TARGET_ROOT, TOOLS_DIR, MARKER_FILE, LIMITS, apiUrlFor, installDirFor, runSystemTool,
  checkDownloadHost, validateRelease, readZipEntries, checkZipEntries, checkExtracted, checkProduct, evaluateSignature,
  checkTargetRoot, parseArgs, makePlan, describePlan, install,
} from "../scripts/setup-vscode-test.mjs";

const SCRIPT = path.join(import.meta.dirname, "..", "scripts", "setup-vscode-test.mjs");
const realTargetExistedBefore = fs.existsSync(TARGET_ROOT);
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const DOWNLOAD_URL = `https://vscode.download.prss.microsoft.com/dbazure/download/stable/${PINNED.commit}/VSCode-win32-x64-${PINNED.version}.zip`;
const metaFor = (zip, over = {}) => ({
  url: DOWNLOAD_URL, name: PINNED.version, version: PINNED.commit, productVersion: PINNED.version,
  sha256hash: sha256(zip), supportsFastUpdate: true, ...over,
});
const GOOD_PRODUCT = { nameShort: "Code", version: PINNED.version, commit: PINNED.commit, quality: "stable", win32AppUserModelId: "Microsoft.VisualStudioCode" };
const MS_SIGNATURE = { status: "Valid", subject: "CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US" };

/** A minimal ZIP (stored, no compression). entries: [{ name, data, symlink, encrypted }] */
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const data = Buffer.from(e.data ?? "");
    const crc = zlib.crc32(data);
    const flags = 0x800 | (e.encrypted ? 0x1 : 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(((e.symlink ? 3 : 0) << 8) | 20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8); central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(e.symlink ? 0o120777 * 0x10000 : 0, 38); central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const layout = (product = GOOD_PRODUCT) => ({
  "Code.exe": "a stand-in, never run",
  "bin/code.cmd": "@echo off",
  [`${PINNED.commit.slice(0, 10)}/resources/app/product.json`]: JSON.stringify(product),
});
const zipOf = (files) => makeZip(Object.entries(files).map(([name, data]) => ({ name, data })));

function tempBase(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-vstest-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

/** A fake Microsoft update server. Records every request (method + URL). */
function fakeServer({ meta, zip, headLength }) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const method = options.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url === apiUrlFor()) return Response.json(meta);
    if (url === meta.url && method === "HEAD") return new Response(null, { status: 200, headers: { "content-length": String(headLength ?? zip?.length ?? 1) } });
    if (url === meta.url && method === "GET") return new Response(zip);
    return new Response("not found", { status: 404 });
  };
  return { fetchImpl, calls };
}

/** Fake system tools: "tar" writes the given files into its -C folder; "powershell" answers a signature. */
function fakeTools({ files = layout(), signature = MS_SIGNATURE, extraFile = null } = {}) {
  const calls = [];
  const runTool = (name, args, options = {}) => {
    calls.push({ name, program: SYSTEM_TOOLS[name], args, signedFile: options.env?.KIRITAN_SIGNED_FILE });
    if (name === "tar") {
      const dest = args[args.indexOf("-C") + 1];
      for (const [rel, data] of Object.entries({ ...files, ...(extraFile ? { [extraFile]: "unlisted" } : {}) })) {
        const file = path.join(dest, ...rel.split("/"));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, data);
      }
      return "";
    }
    if (name === "powershell") return JSON.stringify(signature);
    throw new Error(`unexpected tool ${name}`);
  };
  return { runTool, calls };
}

const tempDownloads = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("kiritan-vscode-dl-")).sort();
const stagingFolders = (root) => (fs.existsSync(root) ? fs.readdirSync(root).filter((n) => n.startsWith(".s-")) : []);

// ---------------- Release details and the download host ----------------

test("validateRelease accepts Microsoft's answer only for the pinned version, commit, SHA-256 and URL", () => {
  const meta = metaFor(Buffer.from("zip"));
  assert.deepEqual(validateRelease(meta), { url: DOWNLOAD_URL, sha256: meta.sha256hash, version: PINNED.version, commit: PINNED.commit, fileName: `VSCode-win32-x64-${PINNED.version}.zip` });
  const bad = [
    ["another version", { productVersion: "1.147.0" }],
    ["another commit", { version: PINNED.commit.replace(/^./, (c) => (c === "0" ? "1" : "0")) }],
    ["no SHA-256", { sha256hash: undefined }],
    ["a SHA-1 instead of a SHA-256", { sha256hash: "01e8d0013fc6f2db014fe7222ed25ec3f8c70a92" }],
    ["an uppercase SHA-256", { sha256hash: "A".repeat(64) }],
    ["http", { url: DOWNLOAD_URL.replace("https:", "http:") }],
    ["another host", { url: DOWNLOAD_URL.replace("vscode.download.prss.microsoft.com", "downloads.example.com") }],
    ["a URL without the commit", { url: DOWNLOAD_URL.replace(`/${PINNED.commit}/`, "/latest/") }],
    ["another file", { url: DOWNLOAD_URL.replace(".zip", ".exe") }],
    ["the user installer", { url: DOWNLOAD_URL.replace("VSCode-win32-x64", "VSCodeUserSetup-x64") }],
  ];
  for (const [label, over] of bad) assert.throws(() => validateRelease({ ...meta, ...over }), Error, label);
  assert.throws(() => validateRelease(null), /didn't send release details/);
});

test("checkDownloadHost: https on Microsoft's VS Code servers only (look-alikes and credentials are refused)", () => {
  assert.equal(checkDownloadHost(DOWNLOAD_URL).hostname, "vscode.download.prss.microsoft.com");
  const withLogin = new URL("https://update.code.visualstudio.com/x.zip"); // built at runtime: no credential in the source
  withLogin.username = "someone";
  withLogin.password = "not-a-real-one";
  for (const url of [
    "http://update.code.visualstudio.com/x.zip",
    "https://vscode.download.prss.microsoft.com.evil.example/x.zip",
    "https://evil.example/vscode.download.prss.microsoft.com/x.zip",
    withLogin.href,
    "ftp://update.code.visualstudio.com/x.zip",
    "not a url",
  ]) assert.throws(() => checkDownloadHost(url), Error, url);
});

// ---------------- The ZIP's file list ----------------

test("readZipEntries reads names, sizes, links and encryption without extracting; a non-ZIP is refused", (t) => {
  const base = tempBase(t);
  const file = path.join(base, "a.zip");
  fs.writeFileSync(file, makeZip([{ name: "dir/" }, { name: "dir/a.txt", data: "12345" }, { name: "link", symlink: true }, { name: "secret.bin", data: "x", encrypted: true }]));
  const entries = readZipEntries(file);
  assert.deepEqual(entries.map((e) => [e.name, e.uncompressed, e.isDirectory, e.isSymlink, e.encrypted]), [
    ["dir/", 0, true, false, false], ["dir/a.txt", 5, false, false, false], ["link", 0, false, true, false], ["secret.bin", 1, false, false, true],
  ]);
  fs.writeFileSync(path.join(base, "not.zip"), "plain text");
  assert.throws(() => readZipEntries(path.join(base, "not.zip")), /isn't a ZIP file/);
  assert.throws(() => readZipEntries(file, { maxEntries: 3 }), /more than 3/);
});

const UNSAFE_NAMES = [
  ["parent folder", "../evil.txt"],
  ["parent folder, deeper", "a/../../evil.txt"],
  ["parent folder, backslashes", "a\\..\\..\\evil.txt"],
  ["absolute, slash", "/evil.txt"],
  ["absolute, backslash", "\\evil.txt"],
  ["UNC path", "\\\\server\\share\\evil.txt"],
  ["drive letter", "C:/evil.txt"],
  ["drive-relative", "C:evil.txt"],
  ["alternate data stream", "readme.txt:hidden"],
  ["reserved name", "con.txt"],
  ["reserved name in a folder", "a/NUL"],
  ["reserved COM port", "a/com1.log"],
  ["NUL character", "a\0b.txt"],
  ["a character Windows forbids", "a/b?.txt"],
  ["trailing dot", "folder./a.txt"],
  ["trailing space", "a/b.txt "],
  ["just a dot segment", "./a.txt"],
];

test("checkZipEntries refuses every unsafe name before anything is extracted (table)", (t) => {
  const dest = path.join(tempBase(t), "dest");
  for (const [label, name] of UNSAFE_NAMES) {
    assert.throws(() => checkZipEntries([{ name, uncompressed: 1 }], dest), /Unsafe ZIP entry/, label);
  }
  assert.throws(() => checkZipEntries([{ name: "link", isSymlink: true }], dest), /symbolic link/);
  assert.throws(() => checkZipEntries([{ name: "x.bin", encrypted: true }], dest), /encrypted/);
  assert.throws(() => checkZipEntries([{ name: "A.txt" }, { name: "a.txt" }], dest), /listed twice/);
  assert.throws(() => checkZipEntries([{ name: "big.bin", uncompressed: 11 }], dest, { maxBytes: 10 }), /add up to more than/);
  assert.throws(() => checkZipEntries([{ name: `${"x".repeat(300)}.txt` }], dest), /characters/);
  assert.equal(fs.existsSync(dest), false, "nothing was created");
  const ok = checkZipEntries([{ name: "bin/", isDirectory: true }, { name: "bin/code.cmd", uncompressed: 9 }, { name: "Code.exe", uncompressed: 21 }], dest);
  assert.deepEqual(ok, { files: ["bin/code.cmd", "code.exe"], directories: 1, totalBytes: 30 });
});

test("checkExtracted: exactly the listed files; an unlisted file, a missing file or a junction is refused", (t) => {
  const base = tempBase(t);
  const staging = path.join(base, "staging");
  fs.mkdirSync(path.join(staging, "bin"), { recursive: true });
  fs.writeFileSync(path.join(staging, "Code.exe"), "x");
  fs.writeFileSync(path.join(staging, "bin", "code.cmd"), "x");
  const expected = { files: ["code.exe", "bin/code.cmd"] };
  assert.deepEqual(checkExtracted(staging, expected), { files: 2 });
  assert.throws(() => checkExtracted(staging, { files: ["code.exe", "bin/code.cmd", "missing.txt"] }), /produced 2 files; the ZIP lists 3/);
  fs.writeFileSync(path.join(staging, "unlisted.dll"), "x");
  assert.throws(() => checkExtracted(staging, expected), /didn't list/);
  fs.rmSync(path.join(staging, "unlisted.dll"));
  fs.mkdirSync(path.join(base, "elsewhere"));
  fs.symlinkSync(path.join(base, "elsewhere"), path.join(staging, "jump"), "junction");
  assert.throws(() => checkExtracted(staging, expected), /link or junction/);
});

// ---------------- product.json and the signature ----------------

test("checkProduct: no \"target\" (or portable mode is impossible), and the pinned version, commit and quality", () => {
  assert.equal(checkProduct(GOOD_PRODUCT), true);
  assert.throws(() => checkProduct({ ...GOOD_PRODUCT, target: "user" }), /installer build/);
  assert.throws(() => checkProduct({ ...GOOD_PRODUCT, target: undefined }), /installer build/, "even an empty target field");
  assert.throws(() => checkProduct({ ...GOOD_PRODUCT, commit: "0".repeat(40) }), /names commit/);
  assert.throws(() => checkProduct({ ...GOOD_PRODUCT, version: "1.147.0" }), /names version/);
  assert.throws(() => checkProduct({ ...GOOD_PRODUCT, quality: "insider" }), /quality/);
});

test("evaluateSignature: only a VALID signature by Microsoft Corporation", () => {
  assert.equal(evaluateSignature(MS_SIGNATURE), true);
  for (const [label, result] of [
    ["not signed", { status: "NotSigned", subject: "" }],
    ["tampered", { status: "HashMismatch", subject: MS_SIGNATURE.subject }],
    ["untrusted chain", { status: "UnknownError", subject: MS_SIGNATURE.subject }],
    ["valid, someone else", { status: "Valid", subject: "CN=Evil Corp, O=Evil Corp, C=US" }],
    ["valid, a look-alike organization", { status: "Valid", subject: "CN=Microsoft Corporation, O=Microsoft Corporation Fake Ltd, C=US" }],
    ["nothing", null],
  ]) assert.throws(() => evaluateSignature(result), Error, label);
});

// ---------------- The dry run ----------------

test("the dry run asks Microsoft only for the release details and the size: no download, no program, nothing written", async (t) => {
  const base = tempBase(t);
  const targetRoot = path.join(base, "vscode-test");
  const zip = zipOf(layout());
  const server = fakeServer({ meta: metaFor(zip), zip, headLength: 158_000_000 });
  const plan = await makePlan({ targetRoot, fetchImpl: server.fetchImpl });
  assert.deepEqual(server.calls, [`GET ${apiUrlFor()}`, `HEAD ${DOWNLOAD_URL}`], "no GET of the ZIP");
  assert.equal(fs.existsSync(targetRoot), false, "nothing was created");
  assert.equal(plan.exists, false);
  assert.equal(plan.destination, installDirFor(targetRoot));
  assert.equal(plan.downloadBytes, 158_000_000);
  const text = describePlan(plan);
  for (const part of [DOWNLOAD_URL, PINNED.version, PINNED.commit, plan.sha256, "158.0 MB", plan.destination, "free on the destination drive"]) {
    assert.ok(text.includes(part), `the dry run shows ${part}`);
  }
  fs.mkdirSync(plan.destination, { recursive: true });
  const again = await makePlan({ targetRoot, fetchImpl: server.fetchImpl });
  assert.equal(again.exists, true);
  assert.match(describePlan(again), /kept unless you add --replace/);
  const huge = fakeServer({ meta: metaFor(zip), zip, headLength: LIMITS.downloadBytes + 1 });
  await assert.rejects(makePlan({ targetRoot, fetchImpl: huge.fetchImpl }), /more than the/);
});

// ---------------- The install (fake server, fake tools) ----------------

test("install: a download that fails the SHA-256 check stops before anything is extracted or started", async (t) => {
  const targetRoot = path.join(tempBase(t), "vscode-test");
  const zip = zipOf(layout());
  const server = fakeServer({ meta: metaFor(Buffer.from("something else")), zip });
  const tools = fakeTools();
  const downloadsBefore = tempDownloads();
  await assert.rejects(install({ targetRoot, fetchImpl: server.fetchImpl, runTool: tools.runTool, log: () => {} }), /failed the SHA-256 check/);
  assert.equal(tools.calls.length, 0, "no tool was started");
  assert.equal(fs.existsSync(installDirFor(targetRoot)), false);
  assert.deepEqual(stagingFolders(targetRoot), []);
  assert.deepEqual(tempDownloads(), downloadsBefore, "the temporary download was deleted");
});

test("install: an unsafe ZIP (path traversal) stops before extraction, and nothing lands outside", async (t) => {
  const targetRoot = path.join(tempBase(t), "vscode-test");
  const zip = makeZip([{ name: "Code.exe", data: "x" }, { name: "../evil.txt", data: "escaped" }]);
  const server = fakeServer({ meta: metaFor(zip), zip });
  const tools = fakeTools();
  await assert.rejects(install({ targetRoot, fetchImpl: server.fetchImpl, runTool: tools.runTool, log: () => {} }), /Unsafe ZIP entry "\.\.\/evil\.txt"/);
  assert.equal(tools.calls.length, 0, "tar was never started");
  assert.equal(fs.existsSync(path.join(targetRoot, "evil.txt")), false);
  assert.equal(fs.existsSync(path.join(path.dirname(targetRoot), "evil.txt")), false);
  assert.deepEqual(stagingFolders(targetRoot), []);
});

for (const [label, tools, expected] of [
  ["product.json with \"target\" (an installer build)", () => fakeTools({ files: layout({ ...GOOD_PRODUCT, target: "user" }) }), /installer build/],
  ["product.json for another commit", () => fakeTools({ files: layout({ ...GOOD_PRODUCT, commit: "0".repeat(40) }) }), /names commit/],
  ["Code.exe not signed by Microsoft", () => fakeTools({ signature: { status: "Valid", subject: "CN=Evil Corp, O=Evil Corp" } }), /not by Microsoft/],
  ["Code.exe with a broken signature", () => fakeTools({ signature: { status: "HashMismatch", subject: MS_SIGNATURE.subject } }), /isn't valid/],
  ["extraction producing a file the ZIP didn't list", () => fakeTools({ extraFile: "planted.dll" }), /didn't list/],
]) {
  test(`install: ${label} is refused; nothing is installed and the staging folder is removed`, async (t) => {
    const targetRoot = path.join(tempBase(t), "vscode-test");
    const files = layout(label.includes("commit") ? { ...GOOD_PRODUCT, commit: "0".repeat(40) } : label.includes("target") ? { ...GOOD_PRODUCT, target: "user" } : GOOD_PRODUCT);
    const zip = zipOf(files);
    const server = fakeServer({ meta: metaFor(zip), zip });
    const fake = tools();
    await assert.rejects(install({ targetRoot, fetchImpl: server.fetchImpl, runTool: fake.runTool, log: () => {} }), expected);
    assert.equal(fs.existsSync(installDirFor(targetRoot)), false);
    assert.deepEqual(stagingFolders(targetRoot), []);
  });
}

test("install: the happy path installs only after every check; only tar and PowerShell are started (by full path), never Code.exe", async (t) => {
  const targetRoot = path.join(tempBase(t), "vscode-test");
  const zip = zipOf(layout());
  const server = fakeServer({ meta: metaFor(zip), zip });
  const tools = fakeTools();
  const downloadsBefore = tempDownloads();
  const result = await install({ targetRoot, fetchImpl: server.fetchImpl, runTool: tools.runTool, log: () => {} });
  const dest = installDirFor(targetRoot);
  assert.equal(result.destination, dest);
  assert.deepEqual(server.calls, [`GET ${apiUrlFor()}`, `HEAD ${DOWNLOAD_URL}`, `GET ${DOWNLOAD_URL}`]);
  assert.deepEqual(tools.calls.map((c) => [c.name, c.program]), [["tar", SYSTEM_TOOLS.tar], ["powershell", SYSTEM_TOOLS.powershell]]);
  assert.ok(tools.calls.every((c) => !/code\.exe$/i.test(c.program)), "Code.exe is never the program started");
  assert.equal(path.basename(tools.calls[1].signedFile), "Code.exe", "PowerShell only READS Code.exe's signature");
  assert.ok(fs.statSync(path.join(dest, "data")).isDirectory(), "the data folder makes the copy portable by itself");
  const marker = JSON.parse(fs.readFileSync(path.join(dest, MARKER_FILE), "utf8"));
  assert.equal(marker.commit, PINNED.commit);
  assert.equal(marker.sha256, sha256(zip));
  assert.deepEqual(stagingFolders(targetRoot), []);
  assert.deepEqual(tempDownloads(), downloadsBefore);
});

test("install: an existing copy is never overwritten without --replace; with it, the old copy goes only after the new one passed", async (t) => {
  const targetRoot = path.join(tempBase(t), "vscode-test");
  const dest = installDirFor(targetRoot);
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, "old-copy.txt"), "the old copy");
  const zip = zipOf(layout());
  const server = fakeServer({ meta: metaFor(zip), zip });
  await assert.rejects(install({ targetRoot, fetchImpl: server.fetchImpl, runTool: fakeTools().runTool, log: () => {} }), /already exists/);
  assert.deepEqual(server.calls, [], "refused before even asking Microsoft's server");
  const bad = fakeTools({ signature: { status: "NotSigned", subject: "" } });
  await assert.rejects(install({ targetRoot, fetchImpl: server.fetchImpl, runTool: bad.runTool, replace: true, log: () => {} }), /isn't valid/);
  assert.equal(fs.readFileSync(path.join(dest, "old-copy.txt"), "utf8"), "the old copy", "a failing new copy leaves the old one untouched");
  await install({ targetRoot, fetchImpl: server.fetchImpl, runTool: fakeTools().runTool, replace: true, log: () => {} });
  assert.equal(fs.existsSync(path.join(dest, "old-copy.txt")), false, "replaced");
  assert.ok(fs.existsSync(path.join(dest, MARKER_FILE)));
  assert.deepEqual(fs.readdirSync(targetRoot), [PINNED.version], "no old copy or staging folder left behind");
});

test("install: the final move waits while Windows keeps a new file open (EPERM/EACCES/EBUSY), at most 30 s; other errors fail at once", async (t) => {
  const zip = zipOf(layout());
  const busy = (code) => Object.assign(new Error(`${code}: file in use`), { code });
  // Busy twice, then free: installed, after two short waits (the waits are fake: nothing really sleeps).
  {
    const targetRoot = path.join(tempBase(t), "vscode-test");
    const server = fakeServer({ meta: metaFor(zip), zip });
    let failures = 0;
    const waits = [];
    const rename = (from, to) => { if (failures++ < 2) throw busy("EPERM"); fs.renameSync(from, to); };
    await install({ targetRoot, fetchImpl: server.fetchImpl, runTool: fakeTools().runTool, rename, sleep: async (ms) => { waits.push(ms); }, log: () => {} });
    assert.deepEqual(waits, [500, 500]);
    assert.ok(fs.existsSync(path.join(installDirFor(targetRoot), MARKER_FILE)));
    assert.deepEqual(stagingFolders(targetRoot), []);
  }
  // Busy for good: it gives up after 30 s of (fake) waiting, removes the staging folder and installs nothing.
  {
    const targetRoot = path.join(tempBase(t), "vscode-test");
    const server = fakeServer({ meta: metaFor(zip), zip });
    let waited = 0;
    await assert.rejects(install({ targetRoot, fetchImpl: server.fetchImpl, runTool: fakeTools().runTool, rename: () => { throw busy("EBUSY"); }, sleep: async (ms) => { waited += ms; }, log: () => {} }), /EBUSY/);
    assert.equal(waited, 30_000);
    assert.equal(fs.existsSync(installDirFor(targetRoot)), false);
    assert.deepEqual(stagingFolders(targetRoot), []);
  }
  // Not a "file in use" error: no waiting at all.
  {
    const targetRoot = path.join(tempBase(t), "vscode-test");
    const server = fakeServer({ meta: metaFor(zip), zip });
    let waits = 0;
    await assert.rejects(install({ targetRoot, fetchImpl: server.fetchImpl, runTool: fakeTools().runTool, rename: () => { throw busy("ENOENT"); }, sleep: async () => { waits++; }, log: () => {} }), /ENOENT/);
    assert.equal(waits, 0);
  }
});

test("install --replace: if the new copy can't be moved into place, the old copy is put back exactly where it was", async (t) => {
  const targetRoot = path.join(tempBase(t), "vscode-test");
  const dest = installDirFor(targetRoot);
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, "old-copy.txt"), "the old copy");
  const zip = zipOf(layout());
  const server = fakeServer({ meta: metaFor(zip), zip });
  const rename = (from, to) => {
    if (path.basename(from).startsWith(".s-")) throw Object.assign(new Error("EBUSY: file in use"), { code: "EBUSY" });
    fs.renameSync(from, to);
  };
  await assert.rejects(install({ targetRoot, fetchImpl: server.fetchImpl, runTool: fakeTools().runTool, replace: true, rename, sleep: async () => {}, log: () => {} }), /EBUSY/);
  assert.equal(fs.readFileSync(path.join(dest, "old-copy.txt"), "utf8"), "the old copy");
  assert.deepEqual(fs.readdirSync(targetRoot), [PINNED.version], "no .old-* or staging folder left");
});

// ---------------- Where it may install, and what it may start ----------------

test("the destination is fixed: mentor/tools/vscode-test (Git-ignored), or a test folder in the temp folder; links are refused", (t) => {
  const base = tempBase(t);
  assert.equal(checkTargetRoot(TARGET_ROOT), TARGET_ROOT);
  assert.equal(path.dirname(TARGET_ROOT), TOOLS_DIR);
  const gitignore = fs.readFileSync(path.join(TOOLS_DIR, "..", "..", ".gitignore"), "utf8");
  assert.match(gitignore, /^mentor\/tools\/$/m, "mentor/tools/ is Git-ignored");
  for (const elsewhere of [path.join(TOOLS_DIR, "..", "lessons-copy"), path.join(os.homedir(), ".vscode"), path.join(os.homedir(), "Desktop", "vscode")]) {
    assert.throws(() => checkTargetRoot(elsewhere), /may only be installed in/, elsewhere);
  }
  fs.mkdirSync(path.join(base, "real"));
  fs.symlinkSync(path.join(base, "real"), path.join(base, "jump"), "junction");
  assert.throws(() => checkTargetRoot(path.join(base, "jump")), /link or junction/);
});

test("command-line options: only --yes and --replace (there's no option to change the destination or the version)", () => {
  assert.deepEqual(parseArgs([]), { yes: false, replace: false });
  assert.deepEqual(parseArgs(["--yes"]), { yes: true, replace: false });
  assert.deepEqual(parseArgs(["--yes", "--replace"]), { yes: true, replace: true });
  for (const args of [["--dest", "C:\\x"], ["--version=1.2.3"], ["-y"], ["yes"]]) assert.throws(() => parseArgs(args), /Unknown option/, args.join(" "));
});

test("the script starts programs only through runSystemTool: Windows' own tar.exe and PowerShell, by full path; never anything downloaded", () => {
  const source = fs.readFileSync(SCRIPT, "utf8");
  const starts = source.match(/\b(execFileSync|execFile|execSync|exec|spawnSync|spawn|fork)\s*\(/g) ?? [];
  assert.deepEqual(starts, ["execFileSync("], "exactly one place starts a program");
  assert.match(source, /execFileSync\(SYSTEM_TOOLS\[name\]/, "and it only starts an allowed system tool");
  assert.deepEqual(Object.values(SYSTEM_TOOLS), ["C:\\Windows\\System32\\tar.exe", "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"]);
  for (const name of ["Code.exe", "code", "node", "cmd", "constructor", "__proto__"]) {
    assert.throws(() => runSystemTool(name, []), /Not an allowed system tool/, name);
  }
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""); // the header comment explains argv.json; only code counts
  assert.doesNotMatch(code, /process\.env\.(USERPROFILE|APPDATA)|\.vscode[\\/]argv|homedir\(\)/, "its code never looks at your VS Code profile");
});

test("these tests left the real mentor/tools/vscode-test exactly as it was", () => {
  assert.equal(fs.existsSync(TARGET_ROOT), realTargetExistedBefore);
});
