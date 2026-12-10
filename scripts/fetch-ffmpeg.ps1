<#
  Puts ffmpeg and ffprobe where Tauri expects its bundled sidecars:
    src-tauri/binaries/ffmpeg-<target-triple>.exe  and  ffprobe-<target-triple>.exe

  Downloads the official "release essentials" build from gyan.dev (the build the winget package Gyan.FFmpeg ships),
  checks it against the SHA-256 published next to it, and copies the two executables. Nothing is installed.

  Usage (from the project folder):
    npm run ffmpeg:fetch
    npm run ffmpeg:fetch -- -Force                          # replace binaries that are already there
    npm run ffmpeg:fetch -- -Triple x86_64-pc-windows-msvc  # another Rust target (default: the active toolchain's host)

  Already have ffmpeg? You do not need this script: `cargo build` (build.rs) links the first ffmpeg / ffprobe it
  finds (EZEDIT_FFMPEG / EZEDIT_FFPROBE, PATH, the winget package) into the same place.
#>
param(
  [string[]]$Triple,
  [string]$Url = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
  [switch]$Force
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"   # the progress bar makes Invoke-WebRequest very slow in Windows PowerShell

$root = Split-Path -Parent $PSScriptRoot
$bin = Join-Path $root "src-tauri\binaries"
New-Item -ItemType Directory -Force -Path $bin | Out-Null

if (-not $Triple -or $Triple.Count -eq 0) {
  $host_ = (& rustc -vV | Select-String '^host:\s*(\S+)').Matches[0].Groups[1].Value
  if (-not $host_) { throw "Could not read the Rust host triple (is rustc installed?). Pass -Triple explicitly." }
  $Triple = @($host_)
}
foreach ($t in $Triple) {
  if ($t -notmatch 'windows') { throw "This script only fetches Windows builds (got '$t'). On macOS / Linux install ffmpeg and put it in src-tauri/binaries by hand (see the README there)." }
}

$missing = @()
foreach ($t in $Triple) {
  foreach ($name in "ffmpeg", "ffprobe") {
    if ($Force -or -not (Test-Path (Join-Path $bin "$name-$t.exe"))) { $missing += "$name-$t.exe" }
  }
}
if ($missing.Count -eq 0) { Write-Host "Already in place (use -Force to replace):"; Get-ChildItem $bin -Filter "ff*-*.exe" | ForEach-Object { "  " + $_.Name }; return }

$work = Join-Path ([IO.Path]::GetTempPath()) ("ezedit-ffmpeg-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $work | Out-Null
try {
  $zip = Join-Path $work "ffmpeg.zip"
  Write-Host "Downloading $Url ..."
  Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $zip

  # the publisher's checksum; a mismatch stops everything
  $expected = (Invoke-WebRequest -UseBasicParsing -Uri "$Url.sha256").Content.ToString().Trim().Split()[0].ToLower()
  $actual = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLower()
  if ($actual -ne $expected) { throw "SHA-256 mismatch: expected $expected, got $actual. Not using the download." }
  Write-Host "SHA-256 OK ($actual)"

  Expand-Archive -Path $zip -DestinationPath $work -Force
  foreach ($name in "ffmpeg", "ffprobe") {
    $exe = Get-ChildItem -Path $work -Recurse -Filter "$name.exe" | Select-Object -First 1
    if (-not $exe) { throw "$name.exe is not in the archive." }
    foreach ($t in $Triple) {
      $dest = Join-Path $bin "$name-$t.exe"
      if (-not $Force -and (Test-Path $dest)) { continue }
      Copy-Item -Force $exe.FullName $dest
      Write-Host ("  {0}  ({1:N0} MB)" -f $dest, ((Get-Item $dest).Length / 1MB))
    }
  }
  Write-Host "Done. 'npm run tauri build' now packs them into the installer."
}
finally {
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
