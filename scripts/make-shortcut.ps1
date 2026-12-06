# Agent Pi - create a desktop shortcut to the GUI.
# Run:  powershell -ExecutionPolicy Bypass -File scripts\make-shortcut.ps1

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot

$app = Join-Path $repo "dist\win-unpacked\Agent Pi.exe"
if (-not (Test-Path $app)) {
    $app = Join-Path $env:LOCALAPPDATA "Programs\Agent Pi\Agent Pi.exe"
}
if (-not (Test-Path $app)) {
    Write-Host "Agent Pi is not built yet. Run: cd desktop; npm.cmd run dist" -ForegroundColor Yellow
    Read-Host "Press Enter to close"
    exit 1
}

$link = Join-Path ([Environment]::GetFolderPath("Desktop")) "Agent Pi.lnk"
$shell = New-Object -ComObject WScript.Shell
$sc = $shell.CreateShortcut($link)
$sc.TargetPath = $app
# Working directory is the app's own folder: it needs its DLLs beside it.
$sc.WorkingDirectory = Split-Path -Parent $app
$sc.IconLocation = $app
$sc.Description = "Agent Pi - the desktop window for Keel"
$sc.Save()

Write-Host "Shortcut created:" -ForegroundColor Green
Write-Host "  $link"
Write-Host "  -> $app"
Write-Host ""
Write-Host "The agent folder is pinned in settings.json, so it no longer"
Write-Host "matters how the app is launched."
Read-Host "Press Enter to close"
