// The staged-file secret scan (M0): checks EXACTLY what `git commit` would save, before it's saved.
//
// It reads the staged version of each file (`git show :path`), not the file on disk. So if you fix a
// secret but forget to `git add` again, the scan still reports it, because the old version is what
// would be committed. Only read-only git commands are used; values are never printed.
//
// Text encodings: UTF-8, and UTF-16 (what PowerShell 5.1's `>` writes) with or without a BOM.
// Files it still can't read (real binaries like images, or files over 2 MB) are NOT silently counted as
// checked: they're listed by name, so you can look at them yourself (found after the first commit, 2026-11-28).

import { execFile } from "node:child_process";

import { scanSecrets, isSecretFileName } from "./privacy.js";

const MAX_BLOB_BYTES = 2 * 1024 * 1024;

function git(args, cwd, { encoding = "utf8" } = {}) {
  return new Promise((resolve) => {
    execFile("git", ["-c", "core.quotepath=off", ...args], { cwd, encoding, windowsHide: true, timeout: 20000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: stdout, err: String(stderr ?? "") });
    });
  });
}

// Share of zero bytes at even (start 0) or odd (start 1) positions of a sample.
function zeroShare(sample, start) {
  let zeros = 0;
  let total = 0;
  for (let i = start; i < sample.length; i += 2) {
    total++;
    if (sample[i] === 0) zeros++;
  }
  return total ? zeros / total : 0;
}

const evenLength = (buf) => buf.subarray(0, buf.length - (buf.length % 2));

/**
 * Turns file bytes into text. Returns { text, encoding }, or null when it isn't text we can read (binary).
 * UTF-16 without a BOM is recognised when almost every other byte is 0 (true for mostly-English code).
 */
export function decodeText(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: buf.subarray(3).toString("utf8"), encoding: "UTF-8" };
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { text: evenLength(buf.subarray(2)).toString("utf16le"), encoding: "UTF-16 LE" };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return { text: Buffer.from(evenLength(buf.subarray(2))).swap16().toString("utf16le"), encoding: "UTF-16 BE" };
  const sample = buf.subarray(0, 8000);
  if (!sample.includes(0)) return { text: buf.toString("utf8"), encoding: "UTF-8" };
  if (zeroShare(sample, 1) > 0.9 && zeroShare(sample, 0) < 0.1) return { text: evenLength(buf).toString("utf16le"), encoding: "UTF-16 LE" };
  if (zeroShare(sample, 0) > 0.9 && zeroShare(sample, 1) < 0.1) return { text: Buffer.from(evenLength(buf)).swap16().toString("utf16le"), encoding: "UTF-16 BE" };
  return null;
}

/**
 * Scans the staged files of the repository that contains `cwd`.
 * Returns { ok, repo, files, scanned, notScanned: [{ file, reason }], findings: [{ file, line, label }] }
 * or { ok: false, error }.
 */
export async function scanStaged({ cwd = process.cwd() } = {}) {
  const top = await git(["rev-parse", "--show-toplevel"], cwd);
  if (!top.ok) return { ok: false, error: "This folder isn't a Git repository yet (run git init first)." };
  const repo = top.out.trim();
  const list = await git(["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"], repo);
  if (!list.ok) return { ok: false, error: `git diff --cached failed: ${list.err.trim().split("\n")[0]}` };
  const files = list.out.split("\0").filter(Boolean);
  const findings = [];
  const notScanned = [];
  let scanned = 0;
  for (const file of files) {
    if (isSecretFileName(file)) findings.push({ file, line: null, label: "a secret file (it belongs in .gitignore, not in Git)" });
    const blob = await git(["show", `:${file}`], repo, { encoding: "buffer" });
    if (!blob.ok || !Buffer.isBuffer(blob.out)) {
      notScanned.push({ file, reason: "couldn't be read from Git" });
      continue;
    }
    if (blob.out.length > MAX_BLOB_BYTES) {
      notScanned.push({ file, reason: "over 2 MB" });
      continue;
    }
    const decoded = decodeText(blob.out);
    if (!decoded) {
      notScanned.push({ file, reason: "binary" });
      continue;
    }
    scanned++;
    for (const f of scanSecrets(decoded.text)) findings.push({ file, line: f.line, label: f.label });
  }
  return { ok: true, repo, files: files.length, scanned, notScanned, findings };
}
