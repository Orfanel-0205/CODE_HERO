// The staged-file secret scan (M0): checks EXACTLY what `git commit` would save, before it's saved.
//
// It reads the staged version of each file (`git show :path`), not the file on disk. So if you fix a
// secret but forget to `git add` again, the scan still reports it, because the old version is what
// would be committed. Only read-only git commands are used; values are never printed.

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

/**
 * Scans the staged files of the repository that contains `cwd`.
 * Returns { ok, repo, files, findings: [{ file, line, label }] } or { ok: false, error }.
 */
export async function scanStaged({ cwd = process.cwd() } = {}) {
  const top = await git(["rev-parse", "--show-toplevel"], cwd);
  if (!top.ok) return { ok: false, error: "This folder isn't a Git repository yet (run git init first)." };
  const repo = top.out.trim();
  const list = await git(["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"], repo);
  if (!list.ok) return { ok: false, error: `git diff --cached failed: ${list.err.trim().split("\n")[0]}` };
  const files = list.out.split("\0").filter(Boolean);
  const findings = [];
  for (const file of files) {
    if (isSecretFileName(file)) findings.push({ file, line: null, label: "a secret file (it belongs in .gitignore, not in Git)" });
    const blob = await git(["show", `:${file}`], repo, { encoding: "buffer" });
    if (!blob.ok || !Buffer.isBuffer(blob.out)) continue;
    if (blob.out.length > MAX_BLOB_BYTES || blob.out.subarray(0, 8000).includes(0)) continue; // binary or huge
    for (const f of scanSecrets(blob.out.toString("utf8"))) findings.push({ file, line: f.line, label: f.label });
  }
  return { ok: true, repo, files: files.length, findings };
}
