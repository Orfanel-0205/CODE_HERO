// Screenshots and screen reading, done only when you ask (or when screen watch is on and your editor is in front).
// The text on screen is read with Windows' built-in OCR, which is free and works offline.
// Images are deleted right away, and everything stays on your laptop.

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SETUP = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, System.Runtime.WindowsRuntime
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class CodeHeroWin { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[CodeHeroWin]::SetProcessDPIAware() | Out-Null

# Windows OCR (text recognition). It uses async WinRT calls, so we wait for each one.
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Wait-WinRT($operation, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation)); $task.Wait(-1) | Out-Null; $task.Result }
function Read-ScreenText([string]$file) {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if (-not $engine) { return @() }
  $storageFile = Wait-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($file)) ([Windows.Storage.StorageFile])
  $stream = Wait-WinRT ($storageFile.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Wait-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Wait-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Wait-WinRT ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    return @($result.Lines | ForEach-Object { $_.Text })
  } finally { $stream.Dispose() }
}

# Prints a result as base64 JSON, so any language (even Japanese) survives the trip back to Node.
function Write-Result($data) {
  $json = ConvertTo-Json -InputObject $data -Compress -Depth 3
  [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json))
}
`;

// Captures the main screen into $bmp (the caller saves and disposes it).
const CAPTURE = `
$screenBounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $screenBounds.Width, $screenBounds.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($screenBounds.Left, $screenBounds.Top, 0, 0, $bmp.Size)
$g.Dispose()
`;

/** Screenshot of your main screen: { imageBase64, lines } (lines = text read from the screen). */
export async function captureScreen() {
  const file = tempFile();
  try {
    const result = await runPowerShell(`${SETUP}${CAPTURE}
$bmp.Save('${quote(file)}', [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Result @{ lines = @(Read-ScreenText '${quote(file)}') }
`);
    return { imageBase64: (await fs.readFile(file)).toString("base64"), lines: result.lines ?? [] };
  } finally {
    await fs.rm(file, { force: true });
  }
}

/**
 * Reads the screen only if the window in front belongs to one of these apps (like "Code").
 * Returns { app, hash, lines }, or null when another app is in front.
 * The image never leaves PowerShell: only the text comes back, and the image is deleted.
 * "hash" is a tiny fingerprint of the screen, used to skip screens that barely changed.
 */
export async function captureIfCoding(apps) {
  const allowed = apps
    .map((name) => String(name).toLowerCase().replace(/[^a-z0-9._-]/g, ""))
    .filter(Boolean)
    .map((name) => `'${name}'`)
    .join(",");
  const file = tempFile();
  try {
    const result = await runPowerShell(`${SETUP}
$procId = [uint32]0
[CodeHeroWin]::GetWindowThreadProcessId([CodeHeroWin]::GetForegroundWindow(), [ref]$procId) | Out-Null
$app = (Get-Process -Id $procId -ErrorAction SilentlyContinue).ProcessName
$allowed = @(${allowed})
if (-not $app -or ($allowed -notcontains $app.ToLower())) { Write-Result @{ app = "$app" }; exit }
${CAPTURE}
$small = New-Object System.Drawing.Bitmap 32, 18
$gs = [System.Drawing.Graphics]::FromImage($small)
$gs.DrawImage($bmp, 0, 0, 32, 18)
$gs.Dispose()
$values = New-Object 'System.Collections.Generic.List[int]'
for ($y = 0; $y -lt 18; $y++) { for ($x = 0; $x -lt 32; $x++) { $c = $small.GetPixel($x, $y); $values.Add([int](($c.R * 299 + $c.G * 587 + $c.B * 114) / 1000)) } }
$average = ($values | Measure-Object -Average).Average
$hash = -join ($values | ForEach-Object { if ($_ -ge $average) { '1' } else { '0' } })
$small.Dispose()
$bmp.Save('${quote(file)}', [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Result @{ app = $app; hash = $hash; lines = @(Read-ScreenText '${quote(file)}') }
`);
    if (!result.hash) return null;
    return { app: result.app, hash: result.hash, lines: result.lines ?? [] };
  } finally {
    await fs.rm(file, { force: true });
  }
}

/** Reads the text in any image file (used by the tests, and handy for future features). */
export async function readTextFromImage(file) {
  const result = await runPowerShell(`${SETUP}
Write-Result @{ lines = @(Read-ScreenText '${quote(path.resolve(file))}') }
`);
  return result.lines ?? [];
}

function tempFile() {
  return path.join(os.tmpdir(), `codehero-screen-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
}

function quote(text) {
  return text.replace(/'/g, "''");
}

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { windowsHide: true, timeout: 30000 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr.trim() || err.message));
        const last = stdout.trim().split(/\r?\n/).pop() ?? "";
        try {
          resolve(JSON.parse(Buffer.from(last, "base64").toString("utf8")));
        } catch {
          reject(new Error(`Unexpected screen-reader output: ${last.slice(0, 120)}`));
        }
      },
    );
  });
}
