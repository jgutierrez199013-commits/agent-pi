# Agent Pi - diagnostic. ASCII only, BOM-saved (see scripts/setup.ps1).
# Run:  powershell -ExecutionPolicy Bypass -File scripts\diag.ps1
# Writes everything to diag-output.txt in the repo root.

$repo = Split-Path -Parent $PSScriptRoot
$out  = Join-Path $repo "diag-output.txt"
Push-Location $repo

"=== node ===" | Out-File -FilePath $out -Encoding utf8
(& node --version) | Out-File -FilePath $out -Encoding utf8 -Append

"" | Out-File -FilePath $out -Encoding utf8 -Append
"=== node:sqlite integer return type ===" | Out-File -FilePath $out -Encoding utf8 -Append
$probe = @'
const { DatabaseSync } = require("node:sqlite");
const d = new DatabaseSync(":memory:");
d.exec("create table t(n integer, r real, s text)");
d.prepare("insert into t values(?,?,?)").run(7, 1.5, "x");
const row = d.prepare("select n, r, s from t").get();
console.log("n typeof:", typeof row.n, JSON.stringify(String(row.n)));
console.log("r typeof:", typeof row.r);
console.log("s typeof:", typeof row.s);
const c = d.prepare("select count(*) as k from t").get();
console.log("count typeof:", typeof c.k);
const ins = d.prepare("insert into t values(?,?,?)").run(8, 2.5, "y");
console.log("lastInsertRowid typeof:", typeof ins.lastInsertRowid);
console.log("changes typeof:", typeof ins.changes);
try { d.exec("create virtual table f using fts5(body)"); console.log("fts5: yes"); }
catch (e) { console.log("fts5: NO -", e.message); }
'@
$probe | Out-File -FilePath (Join-Path $repo "probe.cjs") -Encoding ascii
(& node --no-warnings (Join-Path $repo "probe.cjs") 2>&1) | Out-File -FilePath $out -Encoding utf8 -Append
Remove-Item (Join-Path $repo "probe.cjs") -ErrorAction SilentlyContinue

"" | Out-File -FilePath $out -Encoding utf8 -Append
"=== failing tests only ===" | Out-File -FilePath $out -Encoding utf8 -Append
$tap = & node --no-warnings --test --test-reporter=tap --experimental-strip-types "test/*.test.ts" 2>&1
$tap | Select-String -Pattern '^not ok' | Out-File -FilePath $out -Encoding utf8 -Append

"" | Out-File -FilePath $out -Encoding utf8 -Append
"=== full TAP for the failures ===" | Out-File -FilePath $out -Encoding utf8 -Append
$capture = $false
foreach ($line in $tap) {
    $s = [string]$line
    if ($s -match '^not ok') { $capture = $true }
    elseif ($s -match '^ok ' -or $s -match '^# Subtest') { $capture = $false }
    if ($capture) { $s | Out-File -FilePath $out -Encoding utf8 -Append }
}

"" | Out-File -FilePath $out -Encoding utf8 -Append
"=== totals ===" | Out-File -FilePath $out -Encoding utf8 -Append
$tap | Select-String -Pattern '^# (tests|pass|fail)' | Out-File -FilePath $out -Encoding utf8 -Append

Pop-Location
Write-Host "Wrote $out" -ForegroundColor Green
