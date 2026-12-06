# Agent Pi — first-time setup on Windows.
# Run once:  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot

Write-Host "Agent Pi setup" -ForegroundColor Cyan
Write-Host ""

# --- Node 22.19+ is required (Pi needs it, and so does node:sqlite) ---
$nodeOk = $false
try {
    $v = (& node --version) -replace '^v',''
    $parts = $v.Split('.')
    $major = [int]$parts[0]; $minor = [int]$parts[1]
    if ($major -gt 22 -or ($major -eq 22 -and $minor -ge 19)) { $nodeOk = $true }
    Write-Host "  node $v $(if($nodeOk){'OK'}else{'- too old, need 22.19+'})"
} catch {
    Write-Host "  node not found" -ForegroundColor Yellow
}
if (-not $nodeOk) {
    Write-Host ""
    Write-Host "Install Node 22.19 or newer first: https://nodejs.org" -ForegroundColor Yellow
    Write-Host "Then run this script again."
    Read-Host "Press Enter to close"
    exit 1
}

# --- Tests run with no install at all; prove the package is sound first ---
Write-Host ""
Write-Host "Running the test suite (no install needed)..."
Push-Location $repo
& node --no-warnings --test --test-reporter=tap --experimental-strip-types "test/*.test.ts" |
    Select-String -Pattern '^# (tests|pass|fail)'
$testsFailed = $LASTEXITCODE -ne 0
Pop-Location
if ($testsFailed) {
    Write-Host "Tests did not pass. Stopping — do not install a red build." -ForegroundColor Red
    Read-Host "Press Enter to close"
    exit 1
}

# --- Pi itself ---
Write-Host ""
if (Get-Command pi -ErrorAction SilentlyContinue) {
    Write-Host "  pi is already installed"
} else {
    Write-Host "Installing Pi (pi.dev)..."
    Invoke-RestMethod https://pi.dev/install.ps1 | Invoke-Expression
}

# --- Register this package with Pi ---
Write-Host ""
Write-Host "Registering agent-pi with Pi..."
& pi install $repo

Write-Host ""
Write-Host "Done." -ForegroundColor Green
Write-Host ""
Write-Host "Next:"
Write-Host "  1. Run 'pi' and then '/login' to authenticate Anthropic."
Write-Host "  2. Start it with start-agent-pi.cmd (double-clickable)."
Write-Host "  3. On its first run it has no name. It will pick one."
Write-Host ""
Write-Host "Shelly's rooms need hosts copied from Shell into"
Write-Host "  souls\shelly\rooms.json   (start from rooms.example.json)"
Write-Host "  souls\shelly\keys.json    (or SHELLY_<ROOM>_KEY env vars)"
Write-Host "Check with /rooms. Until then each room reports 'not wired'."
Read-Host "Press Enter to close"
