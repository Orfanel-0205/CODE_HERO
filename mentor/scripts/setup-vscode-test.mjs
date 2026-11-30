// For the real-VS-Code test only: installs a PORTABLE copy of VS Code into mentor/tools/vscode-test/<version>
// (Git-ignored), so the test never uses the VS Code you work in.
//
//   npm run setup:vscode-test                      shows WHAT would be downloaded (URL, version, commit, SHA-256,
//                                                 size, destination, disk space). Downloads and changes nothing.
//   npm run setup:vscode-test -- --yes             downloads, checks and installs it
//   npm run setup:vscode-test -- --yes --replace   the same, replacing an existing copy (only after the new one
//                                                 passed every check)
//
// Why a portable copy (M2, 2026-11-30): your installed VS Code can't be made portable (its product.json says
// "target": "user"), so a test instance started from it writes your ~/.vscode/argv.json and, by VS Code's own code,
// your taskbar jump list and Windows Recent items. The official ZIP build has no "target", so it can run in portable
// mode, which VS Code itself keeps away from all of those.
//
// Safety:
//   - Pinned version AND commit (the same as your installed VS Code); Microsoft's update server must report both.
//   - The download comes from Microsoft's servers only (https, allowed hosts, also after redirects) and must match the
//     SHA-256 Microsoft publishes for it. It goes into a new, empty temporary folder.
//   - The ZIP's file list is checked BEFORE extracting: no "..", no absolute or drive paths, no ":" (alternate data
//     streams), no reserved Windows names, no symbolic links, no encryption, no duplicates, no path too long, and the
//     total size must fit on the disk.
//   - It's extracted (Windows' own tar.exe) into a new staging folder inside mentor/tools/vscode-test, and checked
//     again: exactly the listed files, nothing else, no links or junctions.
//   - Code.exe must carry a valid Microsoft signature, and product.json must have no "target" and the pinned
//     version and commit. Only then is the copy moved into place.
//   - The downloaded VS Code is never run. The only programs this script starts are Windows' own tar.exe and
//     PowerShell (for Get-AuthenticodeSignature), by full path.
//   - An existing copy is never overwritten without --replace.
// To remove it later: delete the mentor/tools/vscode-test folder.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const PINNED = Object.freeze({
  version: "1.148.0",
  commit: "661626d0e72f97806550790a98fb87116c9db825",
  platform: "win32-x64-archive",
  quality: "stable",
});
export const ALLOWED_HOSTS = Object.freeze(["update.code.visualstudio.com", "vscode.download.prss.microsoft.com"]);
export const TOOLS_DIR = path.resolve(import.meta.dirname, "..", "tools");
export const TARGET_ROOT = path.join(TOOLS_DIR, "vscode-test");
export const MARKER_FILE = "kiritan-test-copy.json";
export const LIMITS = Object.freeze({
  downloadBytes: 400 * 1024 * 1024,
  unpackedBytes: 2 * 1024 ** 3,
  entries: 100_000,
  pathLength: 259, // Windows' classic MAX_PATH (260 with the terminating NUL)
});
// The only programs this script ever starts: Windows' own tools, by full path (never anything downloaded).
export const SYSTEM_TOOLS = Object.freeze({
  tar: "C:\\Windows\\System32\\tar.exe",
  powershell: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
});
const HEADERS = { "User-Agent": "kiritan-setup" };
const UNPACKED_ESTIMATE_FACTOR = 3; // only for the dry run's estimate; the real total is read from the ZIP
const mb = (bytes) => (Number.isFinite(bytes) ? `${(bytes / 1e6).toFixed(1)} MB` : "unknown");

export const apiUrlFor = (pinned = PINNED) =>
  `https://update.code.visualstudio.com/api/versions/${pinned.version}/${pinned.platform}/${pinned.quality}`;
export const installDirFor = (targetRoot, pinned = PINNED) => path.join(targetRoot, pinned.version);

const isInside = (dir, target) => {
  const rel = path.relative(path.resolve(dir).toLowerCase(), path.resolve(target).toLowerCase());
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** Starts one of Windows' own tools (and nothing else). */
export function runSystemTool(name, args, options = {}) {
  if (!Object.hasOwn(SYSTEM_TOOLS, name)) throw new Error(`Not an allowed system tool: ${name}`);
  return execFileSync(SYSTEM_TOOLS[name], args, { windowsHide: true, encoding: "utf8", timeout: 10 * 60 * 1000, maxBuffer: 16 * 1024 * 1024, ...options });
}

// ---------------- Checks (pure, tested without any download) ----------------

/** A download URL must be https, on Microsoft's VS Code servers, with no user name or password. */
export function checkDownloadHost(urlString) {
  let url;
  try { url = new URL(urlString); } catch { throw new Error(`Not a valid URL: ${urlString}`); }
  if (url.protocol !== "https:") throw new Error(`The download must use https (got ${url.protocol}).`);
  if (url.username || url.password) throw new Error("The download URL must not contain a user name or password.");
  if (!ALLOWED_HOSTS.includes(url.hostname.toLowerCase())) throw new Error(`The download must come from Microsoft's VS Code servers (got ${url.hostname}).`);
  return url;
}

/** Microsoft's answer for the pinned release: the version, commit, SHA-256 and URL must all be what we expect. */
export function validateRelease(meta, pinned = PINNED) {
  if (!meta || typeof meta !== "object") throw new Error("Microsoft's update server didn't send release details.");
  if (meta.productVersion !== pinned.version) throw new Error(`Wrong version: expected ${pinned.version}, the server says ${meta.productVersion}.`);
  if (meta.version !== pinned.commit) throw new Error(`Wrong commit: expected ${pinned.commit}, the server says ${meta.version}.`);
  if (typeof meta.sha256hash !== "string" || !/^[0-9a-f]{64}$/.test(meta.sha256hash)) throw new Error("The server didn't publish a valid SHA-256 for the download.");
  const url = checkDownloadHost(meta.url);
  const fileName = `VSCode-${pinned.platform.replace(/-archive$/, "")}-${pinned.version}.zip`;
  if (!url.pathname.includes(`/${pinned.commit}/`) || !url.pathname.endsWith(`/${fileName}`)) {
    throw new Error(`The download URL doesn't name the pinned commit and ${fileName}.`);
  }
  return { url: url.href, sha256: meta.sha256hash, version: meta.productVersion, commit: meta.version, fileName };
}

/** Reads a ZIP file's central directory (the list of files) without extracting anything. ZIP64 is supported. */
export function readZipEntries(file, { maxEntries = LIMITS.entries } = {}) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const tailLength = Math.min(size, 22 + 65535);
    const tail = Buffer.alloc(tailLength);
    fs.readSync(fd, tail, 0, tailLength, size - tailLength);
    let eocd = -1;
    for (let i = tailLength - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("That isn't a ZIP file (no end-of-central-directory record).");
    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locator = eocd - 20;
      if (locator < 0 || tail.readUInt32LE(locator) !== 0x07064b50) throw new Error("Damaged ZIP64 record.");
      const record = Buffer.alloc(56);
      fs.readSync(fd, record, 0, 56, Number(tail.readBigUInt64LE(locator + 8)));
      if (record.readUInt32LE(0) !== 0x06064b50) throw new Error("Damaged ZIP64 record.");
      count = Number(record.readBigUInt64LE(32));
      cdSize = Number(record.readBigUInt64LE(40));
      cdOffset = Number(record.readBigUInt64LE(48));
    }
    if (count > maxEntries) throw new Error(`The ZIP lists ${count} files (more than ${maxEntries}).`);
    if (cdOffset + cdSize > size) throw new Error("Damaged ZIP: the file list points past the end of the file.");
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);
    const entries = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new Error("Damaged ZIP: unreadable file list.");
      const madeBy = cd.readUInt16LE(p + 4) >> 8;
      const flags = cd.readUInt16LE(p + 8);
      let compressed = cd.readUInt32LE(p + 20);
      let uncompressed = cd.readUInt32LE(p + 24);
      const nameLength = cd.readUInt16LE(p + 28);
      const extraLength = cd.readUInt16LE(p + 30);
      const commentLength = cd.readUInt16LE(p + 32);
      const external = cd.readUInt32LE(p + 38);
      if (p + 46 + nameLength + extraLength + commentLength > cd.length) throw new Error("Damaged ZIP: unreadable file list.");
      const name = cd.subarray(p + 46, p + 46 + nameLength).toString(flags & 0x800 ? "utf8" : "latin1");
      if (uncompressed === 0xffffffff || compressed === 0xffffffff) {
        const extra = cd.subarray(p + 46 + nameLength, p + 46 + nameLength + extraLength);
        for (let q = 0; q + 4 <= extra.length;) {
          const id = extra.readUInt16LE(q);
          const length = extra.readUInt16LE(q + 2);
          if (id === 0x0001) {
            let r = q + 4;
            if (uncompressed === 0xffffffff && r + 8 <= q + 4 + length) { uncompressed = Number(extra.readBigUInt64LE(r)); r += 8; }
            if (compressed === 0xffffffff && r + 8 <= q + 4 + length) compressed = Number(extra.readBigUInt64LE(r));
            break;
          }
          q += 4 + length;
        }
      }
      entries.push({
        name,
        uncompressed,
        compressed,
        encrypted: Boolean(flags & 0x1),
        isDirectory: /[\\/]$/.test(name),
        // A link made on Unix: file type 0o120000 in the upper 16 bits of the external attributes.
        isSymlink: madeBy === 3 && ((external >>> 16) & 0o170000) === 0o120000,
      });
      p += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
const BAD_CHARS = /[<>"|?*\x00-\x1f]/;

/**
 * Checks every name in the ZIP against the folder it will be extracted into. Throws on the first unsafe entry.
 * Returns { files: [relative paths, lower case], directories, totalBytes }.
 */
export function checkZipEntries(entries, destDir, { maxBytes = LIMITS.unpackedBytes, maxPathLength = LIMITS.pathLength } = {}) {
  const dest = path.resolve(destDir);
  const seen = new Set();
  const files = [];
  let directories = 0;
  let totalBytes = 0;
  for (const entry of entries) {
    const name = entry.name;
    const fail = (why) => { throw new Error(`Unsafe ZIP entry ${JSON.stringify(name)}: ${why}. Nothing was extracted.`); };
    if (typeof name !== "string" || !name) fail("empty name");
    if (entry.encrypted) fail("encrypted");
    if (entry.isSymlink) fail("a symbolic link");
    if (name.includes("\0")) fail("contains NUL");
    if (/^[\\/]/.test(name) || /^[a-z]:/i.test(name)) fail("an absolute path");
    if (name.includes(":")) fail("contains ':' (a drive or an alternate data stream)");
    const parts = name.split(/[\\/]+/).filter(Boolean);
    if (!parts.length) fail("empty path");
    for (const part of parts) {
      if (part === ".." || part === ".") fail(`contains "${part}"`);
      if (RESERVED_NAME.test(part)) fail("a reserved Windows name");
      if (BAD_CHARS.test(part)) fail("contains a character Windows doesn't allow");
      if (/[. ]$/.test(part)) fail("ends with a dot or a space (Windows would rename it)");
    }
    const target = path.resolve(dest, ...parts);
    if (!isInside(dest, target)) fail("would land outside the destination");
    if (target.length > maxPathLength) fail(`the extracted path would be ${target.length} characters (more than ${maxPathLength})`);
    const key = parts.join("/").toLowerCase();
    if (seen.has(key)) fail("listed twice (names differ only in case, or repeated)");
    seen.add(key);
    if (entry.isDirectory) directories++;
    else {
      files.push(key);
      totalBytes += Number(entry.uncompressed) || 0;
    }
    if (totalBytes > maxBytes) fail(`the files add up to more than ${mb(maxBytes)}`);
  }
  return { files, directories, totalBytes };
}

/**
 * After extraction: the staging folder must hold exactly the files the ZIP listed, and no links or junctions.
 */
export function checkExtracted(stagingDir, expected) {
  const want = new Set(expected.files);
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) throw new Error(`The extracted copy contains a link or junction: ${path.relative(stagingDir, full)}`);
      if (stat.isDirectory()) walk(full);
      else if (stat.isFile()) found.push(path.relative(stagingDir, full).split(path.sep).join("/").toLowerCase());
      else throw new Error(`The extracted copy contains something that isn't a file or folder: ${path.relative(stagingDir, full)}`);
    }
  };
  walk(stagingDir);
  const extra = found.filter((f) => !want.has(f));
  if (extra.length) throw new Error(`Extraction produced files the ZIP didn't list (${extra.length}), e.g. ${extra[0]}.`);
  if (found.length !== want.size) throw new Error(`Extraction produced ${found.length} files; the ZIP lists ${want.size}.`);
  return { files: found.length };
}

/** Finds product.json in an extracted copy (flat, or in the commit-named folder of versioned builds). */
export function findProductJson(root, pinned = PINNED) {
  const candidates = [
    path.join(root, "resources", "app", "product.json"),
    path.join(root, pinned.commit.slice(0, 10), "resources", "app", "product.json"),
  ].filter((f) => fs.existsSync(f));
  if (candidates.length !== 1) throw new Error(`Expected exactly one product.json in the copy, found ${candidates.length}.`);
  return candidates[0];
}

/** product.json: no "target" (or portable mode is impossible), and the pinned version and commit. */
export function checkProduct(product, pinned = PINNED) {
  if (!product || typeof product !== "object") throw new Error("product.json isn't readable.");
  if (Object.hasOwn(product, "target")) throw new Error(`product.json has "target": ${JSON.stringify(product.target)}. That's an installer build, which can't run in portable mode.`);
  if (product.commit !== pinned.commit) throw new Error(`product.json names commit ${product.commit}, not ${pinned.commit}.`);
  if (product.version !== pinned.version) throw new Error(`product.json names version ${product.version}, not ${pinned.version}.`);
  if (product.quality !== pinned.quality) throw new Error(`product.json says quality ${product.quality}, not ${pinned.quality}.`);
  return true;
}

/** Get-AuthenticodeSignature's answer: a valid signature whose signer is Microsoft Corporation. */
export function evaluateSignature(result) {
  const status = String(result?.status ?? "");
  const subject = String(result?.subject ?? "");
  if (status !== "Valid") throw new Error(`Code.exe's signature isn't valid (status: ${status || "none"}).`);
  const fields = subject.split(/,\s*/);
  if (!fields.includes("O=Microsoft Corporation") || !fields.includes("CN=Microsoft Corporation")) {
    throw new Error(`Code.exe is signed, but not by Microsoft Corporation (${subject}).`);
  }
  return true;
}

/** Asks Windows (PowerShell's Get-AuthenticodeSignature) about a file's signature. Reads it; never runs it. */
export function readSignature(file, runTool = runSystemTool) {
  const out = runTool("powershell", [
    "-NoProfile", "-NonInteractive", "-Command",
    "$s = Get-AuthenticodeSignature -LiteralPath $env:KIRITAN_SIGNED_FILE; [pscustomobject]@{ status = [string]$s.Status; subject = [string]$s.SignerCertificate.Subject } | ConvertTo-Json -Compress",
  ], { env: { ...process.env, KIRITAN_SIGNED_FILE: file } });
  return JSON.parse(String(out).trim());
}

/** Free space on the drive holding `dir` (or its nearest existing parent). */
export function freeBytes(dir) {
  let probe = path.resolve(dir);
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const s = fs.statfsSync(probe);
  return Number(s.bavail) * Number(s.bsize);
}

/** The destination must be the Git-ignored mentor/tools/vscode-test (tests may use a folder inside the temp folder). */
export function checkTargetRoot(targetRoot) {
  const resolved = path.resolve(targetRoot);
  if (resolved.toLowerCase() !== TARGET_ROOT.toLowerCase() && !isInside(os.tmpdir(), resolved)) {
    throw new Error(`The copy may only be installed in ${TARGET_ROOT}.`);
  }
  // A link or junction here would send the copy somewhere else: the destination itself, and (for the real one)
  // mentor/tools and mentor/tools/vscode-test, must be ordinary folders (or not exist yet).
  const mustBeReal = resolved.toLowerCase() === TARGET_ROOT.toLowerCase() ? [resolved, TOOLS_DIR] : [resolved];
  for (const p of mustBeReal) {
    if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink()) throw new Error(`${p} is a link or junction, so the destination isn't where it looks.`);
  }
  return resolved;
}

const RETRYABLE = new Set(["EPERM", "EACCES", "EBUSY"]);
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Moves a folder, waiting while Windows still has a file inside it open (measured 2026-11-30: the first install's
 * final move failed with EPERM right after extraction, most likely an antivirus scan of the new Code.exe). Only
 * "file in use" errors are retried, for at most `totalMs`; anything else fails at once.
 */
export async function renameWithRetry(from, to, { rename = fs.renameSync, sleep = defaultSleep, totalMs = 30_000, stepMs = 500 } = {}) {
  for (let waited = 0; ; waited += stepMs) {
    try {
      rename(from, to);
      return waited;
    } catch (err) {
      if (!RETRYABLE.has(err.code) || waited + stepMs > totalMs) throw err;
      await sleep(stepMs);
    }
  }
}

export function parseArgs(argv) {
  const known = new Set(["--yes", "--replace"]);
  const unknown = argv.filter((a) => !known.has(a));
  if (unknown.length) throw new Error(`Unknown option(s): ${unknown.join(" ")}. Use --yes (install) and --replace (replace an existing copy).`);
  return { yes: argv.includes("--yes"), replace: argv.includes("--replace") };
}

// ---------------- The plan (dry run) and the install ----------------

/** Everything the dry run shows. Asks Microsoft's update server for the release details and the size; downloads nothing. */
export async function makePlan({ targetRoot = TARGET_ROOT, pinned = PINNED, fetchImpl = fetch } = {}) {
  const root = checkTargetRoot(targetRoot);
  const apiUrl = apiUrlFor(pinned);
  const res = await fetchImpl(apiUrl, { headers: HEADERS });
  if (!res.ok) throw new Error(`${apiUrl} answered ${res.status}.`);
  const release = validateRelease(await res.json(), pinned);
  const head = await fetchImpl(release.url, { method: "HEAD", headers: HEADERS, redirect: "follow" });
  if (!head.ok) throw new Error(`The download URL answered ${head.status} to a size check.`);
  if (head.url) checkDownloadHost(head.url);
  const length = Number(head.headers.get("content-length"));
  const downloadBytes = Number.isFinite(length) && length > 0 ? length : null;
  if (downloadBytes && downloadBytes > LIMITS.downloadBytes) throw new Error(`The download is ${mb(downloadBytes)}, more than the ${mb(LIMITS.downloadBytes)} limit.`);
  const destination = installDirFor(root, pinned);
  const unpackedEstimate = downloadBytes ? downloadBytes * UNPACKED_ESTIMATE_FACTOR : null;
  return {
    apiUrl,
    ...release,
    downloadBytes,
    unpackedEstimate,
    // The temporary download and the copy are on the same drive here (both on C:), so both count.
    neededEstimate: downloadBytes ? downloadBytes + unpackedEstimate * 1.1 : null,
    destination,
    tempFolder: os.tmpdir(),
    freeOnDestination: freeBytes(root),
    freeOnTemp: freeBytes(os.tmpdir()),
    exists: fs.existsSync(destination),
  };
}

export function describePlan(plan) {
  return [
    "Portable VS Code for the real-VS-Code test (official ZIP build, never run by this script)",
    `  Version:              ${plan.version}`,
    `  Commit:               ${plan.commit}`,
    `  Release details from: ${plan.apiUrl}`,
    `  Download URL:         ${plan.url}`,
    `  Published SHA-256:    ${plan.sha256}`,
    `  Download size:        ${mb(plan.downloadBytes)} (reported by Microsoft's server)`,
    `  Unpacked (estimate):  about ${mb(plan.unpackedEstimate)} (≈ ${UNPACKED_ESTIMATE_FACTOR}× the download; the exact total is read from the ZIP before extracting)`,
    `  Temporary download:   a new folder in ${plan.tempFolder} (deleted afterwards)`,
    `  Destination:          ${plan.destination} (Git-ignored)`,
    `  Disk space:           needs about ${mb(plan.neededEstimate)} while installing; ${mb(plan.freeOnDestination)} free on the destination drive${plan.freeOnTemp !== plan.freeOnDestination ? `, ${mb(plan.freeOnTemp)} on the temp drive` : ""}`,
    `  Existing copy:        ${plan.exists ? "YES: it is kept unless you add --replace" : "none"}`,
  ].join("\n");
}

async function download(url, file, { fetchImpl, sha256, maxBytes = LIMITS.downloadBytes }) {
  const res = await fetchImpl(url, { headers: HEADERS, redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`The download answered ${res.status}.`);
  checkDownloadHost(res.url || url);
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "wx");
  let bytes = 0;
  try {
    for await (const chunk of res.body) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new Error(`The download is bigger than ${mb(maxBytes)}. Stopped.`);
      hash.update(chunk);
      fs.writeSync(fd, chunk);
    }
  } finally {
    fs.closeSync(fd);
  }
  const got = hash.digest("hex");
  if (got !== sha256) throw new Error(`The download failed the SHA-256 check (expected ${sha256}, got ${got}). Nothing was installed.`);
  return bytes;
}

/**
 * Downloads, checks and installs the copy. Every check runs before the copy is moved into place; on any failure the
 * download and the staging folder are deleted and an existing copy is left exactly as it was.
 */
export async function install({ targetRoot = TARGET_ROOT, pinned = PINNED, fetchImpl = fetch, runTool = runSystemTool, replace = false, log = console.log, rename = fs.renameSync, sleep = defaultSleep } = {}) {
  const root = checkTargetRoot(targetRoot);
  const destination = installDirFor(root, pinned);
  if (fs.existsSync(destination) && !replace) {
    throw new Error(`A copy already exists in ${destination}. Nothing was downloaded. Add --replace to replace it.`);
  }
  const plan = await makePlan({ targetRoot: root, pinned, fetchImpl });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-vscode-dl-"));
  let staging = null;
  try {
    const zipFile = path.join(tempDir, plan.fileName);
    log(`  Downloading ${plan.url} ...`);
    const bytes = await download(plan.url, zipFile, { fetchImpl, sha256: plan.sha256 });
    log(`  ✔ ${mb(bytes)} downloaded; it matches Microsoft's published SHA-256`);

    fs.mkdirSync(root, { recursive: true });
    checkTargetRoot(root);
    staging = fs.mkdtempSync(path.join(root, ".s-"));
    // Checked against the FINAL destination too: its path is used afterwards, so its lengths must fit as well.
    const longer = staging.length > destination.length ? staging : destination;
    const listing = checkZipEntries(readZipEntries(zipFile), longer);
    log(`  ✔ ZIP file list is safe: ${listing.files.length} files, ${mb(listing.totalBytes)} unpacked`);
    const free = freeBytes(root);
    if (free < listing.totalBytes * 1.1 + 100e6) throw new Error(`Not enough disk space: ${mb(listing.totalBytes)} needed, ${mb(free)} free.`);

    runTool("tar", ["-xf", zipFile, "-C", staging]);
    const extracted = checkExtracted(staging, listing);
    log(`  ✔ Extracted exactly the ${extracted.files} listed files (no links or junctions)`);

    checkProduct(JSON.parse(fs.readFileSync(findProductJson(staging, pinned), "utf8")), pinned);
    log(`  ✔ product.json: version ${pinned.version}, commit ${pinned.commit.slice(0, 10)}, no "target" (portable mode works)`);
    const exe = path.join(staging, "Code.exe");
    if (!fs.existsSync(exe)) throw new Error("The copy has no Code.exe.");
    evaluateSignature(readSignature(exe, runTool));
    log("  ✔ Code.exe has a valid Microsoft Corporation signature");

    // An empty data folder makes the copy portable even without VSCODE_PORTABLE: its own data then stays inside it.
    fs.mkdirSync(path.join(staging, "data"));
    fs.writeFileSync(path.join(staging, MARKER_FILE), JSON.stringify({
      version: pinned.version, commit: pinned.commit, sha256: plan.sha256, url: plan.url,
      files: extracted.files, unpackedBytes: listing.totalBytes, installedAt: new Date().toISOString(),
    }, null, 2));

    let old = null;
    if (fs.existsSync(destination)) {
      old = `${destination}.old-${Date.now()}`;
      await renameWithRetry(destination, old, { rename, sleep });
    }
    let waited;
    try {
      waited = await renameWithRetry(staging, destination, { rename, sleep });
    } catch (err) {
      if (old) await renameWithRetry(old, destination, { rename, sleep }); // put the old copy back where it was
      throw err;
    }
    if (waited) log(`  (Windows kept a new file open for about ${(waited / 1000).toFixed(1)} s before the copy could be moved into place)`);
    staging = null;
    if (old) fs.rmSync(old, { recursive: true, force: true });
    log(`  ✔ Installed in ${destination}`);
    return { destination, files: extracted.files, unpackedBytes: listing.totalBytes };
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (process.platform !== "win32") throw new Error("This setup is for Windows (the test copy is the Windows ZIP build).");
  const plan = await makePlan();
  console.log(describePlan(plan));
  if (!args.yes) {
    console.log("\nNothing was downloaded or extracted. To install it, run:  npm run setup:vscode-test -- --yes");
    return;
  }
  if (plan.exists && !args.replace) throw new Error(`A copy already exists in ${plan.destination}. Add --replace to replace it.`);
  console.log("");
  await install({ replace: args.replace });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`✖ ${err.message}`);
    process.exit(1);
  });
}
