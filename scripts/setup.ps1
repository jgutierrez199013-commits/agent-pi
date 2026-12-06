# Agent Pi - first-time setup on Windows.
#
# Run once:
#   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
#
# ASCII only, on purpose. PowerShell 5.1 decodes a BOM-less file as the
# system ANSI codepage, where a UTF-8 em dash arrives as three bytes ending
# in 0x94 - which PowerShell accepts as a closing double quote. That ends
# the string early and the parse errors that follow point at the wrong line
# entirely. This file is saved with a BOM and kept to plain ASCII so neither
# can happen.

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot

Write-Host "Agent Pi setup" -ForegroundColor Cyan
Write-Host ""

# --- Node 22.19+ is required: Pi needs it, and so does node:sqlite ---
$nodeOk = $false
$nodeVersion = "not found"
try {
    $nodeVersion = (& node --version) -replace '^v', ''
    $parts = $nodeVersion.Split('.')
    $major = [int]$parts[0]
    $minor = [int]$parts[1]
    if ($major -gt 22 -or ($major -eq 22 -and $minor -ge 19)) { $nodeOk = $true }
} catch {
    $nodeOk = $false
}

if ($nodeOk) {
    Write-Host ("  node " + $nodeVersion + "  OK")
} else {
    Write-Host ("  node " + $nodeVersion + "  - need 22.19 or newer") -ForegroundColor Yellow
    Write-Host ""
    Write-Host "Install Node 22.19+ from https://nodejs.org, then run this again." -ForegroundColor Yellow
    Read-Host "Press Enter to close"
    exit 1
}

# --- The suite needs no install at all. Prove the package is sound first. ---
Write-Host ""
Write-Host "Running the test suite (no install needed)..."
Push-Location $repo
# npm is deliberately not used: its PowerShell shim is blocked by the
# default execution policy on a stock Windows box. node is invoked directly.
& node --no-warnings --test --test-reporter=tap --experimental-strip-types "test/*.test.ts" |
    Tee-Object -Variable testOutput |
    Select-String -Pattern '^# (tests|pass|fail)'
# Capture node's own exit code immediately, before any other command runs.
$nodeExit = $LASTEXITCODE
Pop-Location

$failLine = $testOutput | Select-String -Pattern '^# fail (\d+)' | Select-Object -First 1
$failCount = 0
if ($failLine) { $failCount = [int]$failLine.Matches[0].Groups[1].Value }

if ($nodeExit -ne 0 -or $failCount -gt 0) {
    Write-Host ""
    Write-Host "Tests did not pass. Stopping - a red build is not worth installing." -ForegroundColor Red
    Read-Host "Press Enter to close"
    exit 1
}

# --- A git identity, or self-edits are written but never committed ---
Push-Location $repo
$gitName  = (& git config user.name)  2>$null
$gitEmail = (& git config user.email) 2>$null
Pop-Location
if ([string]::IsNullOrWhiteSpace($gitName) -or [string]::IsNullOrWhiteSpace($gitEmail)) {
    Write-Host ""
    Write-Host "No git author identity in this checkout." -ForegroundColor Yellow
    Write-Host "The agent commits each edit to its own soul files, so the changes can" -ForegroundColor Yellow
    Write-Host "be read as diffs. Without an identity those commits fail silently: the" -ForegroundColor Yellow
    Write-Host "files still change, but nothing is recorded. Set it with:" -ForegroundColor Yellow
    Write-Host ""
    Write-Host "  git config user.name  ""Your Name"""
    Write-Host "  git config user.email ""you@example.com"""
    Write-Host ""
} else {
    Write-Host ("  git identity: " + $gitName + " <" + $gitEmail + ">")
}

# --- Pi itself ---
Write-Host ""
if (Get-Command pi -ErrorAction SilentlyContinue) {
    Write-Host "  pi is already installed"
} else {
    Write-Host "Installing Pi (pi.dev)..."
    Invoke-RestMethod https://pi.dev/install.ps1 | Invoke-Expression
    if (-not (Get-Command pi -ErrorAction SilentlyContinue)) {
        Write-Host ""
        Write-Host "Pi installed but is not on PATH in this window." -ForegroundColor Yellow
        Write-Host "Close this terminal, open a new one, and run this script again." -ForegroundColor Yellow
        Read-Host "Press Enter to close"
        exit 1
    }
}

# --- Register this package with Pi ---
Write-Host ""
Write-Host "Registering agent-pi with Pi..."
& pi install $repo

Write-Host ""
Write-Host "Done." -ForegroundColor Green
Write-Host ""
Write-Host "Next:"
Write-Host "  1. Run 'pi', then '/login' to authenticate."
Write-Host "  2. On its first run it has no name. It will pick one."
Write-Host ""
Write-Host "Shelly's rooms need hosts copied from Shell into:"
Write-Host "  souls\shelly\rooms.json   (start from rooms.example.json)"
Write-Host "  souls\shelly\keys.json    (or SHELLY_<ROOM>_KEY env vars)"
Write-Host "Check with /rooms. Until then each room reports 'not wired'."
Read-Host "Press Enter to close"
