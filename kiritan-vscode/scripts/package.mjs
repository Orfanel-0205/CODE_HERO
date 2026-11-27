// Packs the extension into a .vsix file (a zip in the format VS Code expects), with no extra tools.
// Usage: node scripts/package.mjs   →   dist/kiritan-vscode-<version>.vsix
// (The official tool, @vscode/vsce, would add about 50 packages just for this.)

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const here = path.resolve(import.meta.dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(here, "package.json"), "utf8"));
const FILES = ["package.json", "extension.js", "lib.js", "README.md"];

const stage = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-vsix-"));
fs.mkdirSync(path.join(stage, "extension"));
for (const file of FILES) fs.copyFileSync(path.join(here, file), path.join(stage, "extension", file));

const xml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
fs.writeFileSync(path.join(stage, "extension.vsixmanifest"), `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${pkg.name}" Version="${pkg.version}" Publisher="${pkg.publisher}" />
    <DisplayName>${xml(pkg.displayName)}</DisplayName>
    <Description xml:space="preserve">${xml(pkg.description)}</Description>
    <Tags></Tags>
    <Categories>${pkg.categories.join(",")}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${pkg.engines.vscode}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
  </Assets>
</PackageManifest>
`);
fs.writeFileSync(path.join(stage, "[Content_Types].xml"), `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".md" ContentType="text/markdown" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
</Types>
`);

const dist = path.join(here, "dist");
fs.mkdirSync(dist, { recursive: true });
const out = path.join(dist, `${pkg.name}-${pkg.version}.vsix`);
fs.rmSync(out, { force: true });
// Windows has zip support built in (.NET), so no zip package is needed.
// Each entry is added by hand with "/" in its name: the quick CreateFromDirectory() writes "\",
// and VS Code wouldn't find extension/package.json.
const quote = (p) => p.replace(/'/g, "''");
execFileSync("powershell.exe", ["-NoProfile", "-Command", `
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$stage = '${quote(stage)}'
$zip = [System.IO.Compression.ZipFile]::Open('${quote(out)}', 'Create')
try {
  foreach ($f in Get-ChildItem -LiteralPath $stage -Recurse -File) {
    $name = $f.FullName.Substring($stage.Length + 1).Replace('\\', '/')
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $name) | Out-Null
  }
} finally { $zip.Dispose() }
`], { stdio: "inherit" });
fs.rmSync(stage, { recursive: true, force: true });
console.log(`Packed ${path.relative(process.cwd(), out)} (${(fs.statSync(out).size / 1024).toFixed(1)} KB)`);
