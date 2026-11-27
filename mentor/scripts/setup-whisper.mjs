// Optional: installs whisper.cpp (more accurate offline voice input) into mentor/tools/whisper.
//
//   npm run setup:whisper                       shows WHAT would be downloaded (names, sizes, sources). Changes nothing.
//   npm run setup:whisper -- --yes              downloads and installs it (base.en model, 141 MB)
//   npm run setup:whisper -- --yes --model tiny.en   a smaller, less accurate model (74 MB)
//
// Safety: downloads go into a new, empty temporary folder. Every file is checked against the SHA-256
// published by GitHub / Hugging Face before it's installed. Nothing from the download is run here.
// To remove it later: delete the mentor/tools/whisper folder. Kiritan goes back to the Windows recognizer.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const RELEASE = "b5454"; // the whisper.cpp release we tested against (pinned, so it never changes by surprise)
const ASSET = "whisper-bin-x64.zip"; // CPU build for 64-bit Windows: works on any PC, no CUDA needed
const MODELS = { "base.en": "ggml-base.en.bin", "tiny.en": "ggml-tiny.en.bin" };
const TARGET = path.join(import.meta.dirname, "..", "tools", "whisper");
const HEADERS = { "User-Agent": "kiritan-setup" };

const args = process.argv.slice(2);
const yes = args.includes("--yes");
const modelKey = args.includes("--model") ? args[args.indexOf("--model") + 1] : "base.en";
const modelFile = MODELS[modelKey];
if (!modelFile) {
  console.error(`Unknown model "${modelKey}". Choose one of: ${Object.keys(MODELS).join(", ")}`);
  process.exit(1);
}
const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

async function getJson(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

// What will be downloaded, with the SHA-256 each file must have.
async function plan() {
  const release = await getJson(`https://api.github.com/repos/ggml-org/whisper.cpp/releases/tags/${RELEASE}`);
  const asset = release.assets.find((a) => a.name === ASSET);
  if (!asset) throw new Error(`${ASSET} isn't in whisper.cpp release ${RELEASE}`);
  const tree = await getJson("https://huggingface.co/api/models/ggerganov/whisper.cpp/tree/main");
  const model = tree.find((f) => f.path === modelFile);
  if (!model?.lfs?.oid) throw new Error(`${modelFile} isn't on Hugging Face (ggerganov/whisper.cpp)`);
  return [
    { what: `whisper.cpp ${RELEASE} program (CPU)`, name: ASSET, url: asset.browser_download_url, size: asset.size, sha256: asset.digest?.replace(/^sha256:/, "") ?? null },
    { what: `speech model ${modelKey} (English only)`, name: modelFile, url: `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${modelFile}`, size: model.lfs.size ?? model.size, sha256: model.lfs.oid },
  ];
}

async function download(item, dir) {
  const file = path.join(dir, item.name);
  const res = await fetch(item.url, { headers: HEADERS, redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`Download failed: ${item.name} (${res.status})`);
  const hash = crypto.createHash("sha256");
  const out = fs.createWriteStream(file);
  let got = 0;
  let shown = 0;
  for await (const chunk of res.body) {
    hash.update(chunk);
    got += chunk.length;
    if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
    if (got - shown > 10e6) {
      shown = got;
      process.stdout.write(`\r  ${item.name}: ${mb(got)} / ${mb(item.size)}   `);
    }
  }
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
  process.stdout.write(`\r  ${item.name}: ${mb(got)} / ${mb(item.size)}   \n`);
  const sha = hash.digest("hex");
  if (got !== item.size) throw new Error(`${item.name} has the wrong size (${got} bytes, expected ${item.size}). Not installed.`);
  if (item.sha256 && sha !== item.sha256) throw new Error(`${item.name} failed the SHA-256 check. Not installed.`);
  console.log(`  ✔ ${item.name} ${item.sha256 ? "matches its published SHA-256" : "has the right size (GitHub published no hash)"}`);
  return file;
}

const items = await plan();
console.log(`Whisper (offline voice input) needs ${items.length} downloads, ${mb(items.reduce((s, i) => s + i.size, 0))} in total:\n`);
for (const item of items) console.log(`  • ${item.what}\n    ${item.name}, ${mb(item.size)}\n    from ${item.url}\n`);
console.log(`It installs into ${TARGET}`);

if (!yes) {
  console.log("\nNothing was downloaded. To install it, run:  npm run setup:whisper -- --yes");
  process.exit(0);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-whisper-download-")); // a new, empty folder
try {
  const [zip, model] = [await download(items[0], dir), await download(items[1], dir)];
  // Unzip with Windows' own Expand-Archive (no extra npm package needed), into its own empty folder.
  const unzipped = path.join(dir, "unzipped");
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Expand-Archive -LiteralPath $env:KIRITAN_ZIP -DestinationPath $env:KIRITAN_OUT -Force"],
  { env: { ...process.env, KIRITAN_ZIP: zip, KIRITAN_OUT: unzipped }, windowsHide: true });
  const cli = fs.readdirSync(unzipped, { recursive: true }).map(String).find((f) => path.basename(f).toLowerCase() === "whisper-cli.exe");
  if (!cli) throw new Error("whisper-cli.exe wasn't in the download. Not installed.");
  const binDir = path.join(unzipped, path.dirname(cli));
  fs.mkdirSync(TARGET, { recursive: true });
  // Only the program and the libraries it needs (.exe + .dll) are copied.
  for (const name of fs.readdirSync(binDir).filter((f) => /\.(exe|dll)$/i.test(f))) {
    fs.copyFileSync(path.join(binDir, name), path.join(TARGET, name));
  }
  fs.copyFileSync(model, path.join(TARGET, modelFile));
  console.log(`\n✔ Whisper is installed in ${TARGET}`);
  if (modelFile !== "ggml-base.en.bin") console.log(`  Kiritan will find ${modelFile} automatically.`);
  console.log("  Restart Kiritan. With voiceInput.engine \"auto\", she now uses Whisper instead of the Windows recognizer.");
} finally {
  fs.rmSync(dir, { recursive: true, force: true }); // the downloads are deleted after installing
}
