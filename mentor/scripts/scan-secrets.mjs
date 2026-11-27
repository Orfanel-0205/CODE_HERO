// Run before every commit:  npm --prefix mentor run secrets:scan   (or automatically via .githooks/pre-commit)
// Exit codes: 0 = no secrets in staged files, 1 = possible secrets found (commit should stop), 2 = can't scan.

import { scanStaged } from "../secret-scan.js";

const result = await scanStaged({ cwd: process.cwd() });
if (!result.ok) {
  console.error(`Kiritan secret scan: ${result.error}`);
  process.exit(2);
}
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
console.log(`Kiritan secret scan: ${plural(result.files, "staged file")}, ${result.scanned} scanned.`);
if (result.notScanned.length) {
  // Never counted as "checked": the scan couldn't read them, so look at them yourself.
  console.log(`· ${plural(result.notScanned.length, "file")} NOT scanned (check them yourself):`);
  for (const f of result.notScanned) console.log(`    ${f.file}  (${f.reason})`);
}
if (!result.findings.length) {
  console.log("✓ No secrets found in the staged files.");
  process.exit(0);
}
console.log(`⛔ ${result.findings.length} possible secret${result.findings.length === 1 ? "" : "s"} in staged files (values are never shown):`);
for (const f of result.findings) console.log(`  ${f.file}${f.line ? `:${f.line}` : ""}  ${f.label}`);
console.log("\nFix it before committing:");
console.log("  - A real secret: move it into .env (Git ignores it) and read it with process.env, then `git add` the file again.");
console.log("  - A secret file staged by mistake: git restore --staged <file>, and add its name to .gitignore.");
console.log("  - A harmless example: change it to a placeholder like your-key-here.");
console.log("  - Already committed or pushed? Change the key. Deleting it later doesn't remove it from history.");
process.exit(1);
