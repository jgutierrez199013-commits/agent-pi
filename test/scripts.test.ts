import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");

/**
 * Windows scripts must be plain ASCII, and .ps1 files must carry a BOM.
 *
 * PowerShell 5.1 decodes a BOM-less file as the system ANSI codepage. A
 * UTF-8 em dash then arrives as three bytes ending in 0x94, which
 * PowerShell accepts as a closing double quote: the string terminates
 * early and the resulting parse errors point at a completely different
 * line. It cost a debugging round trip once; this stops it recurring,
 * including when the agent writes these files itself.
 */
const WINDOWS_SCRIPTS = [
  "scripts/setup.ps1",
  "scripts/diag.ps1",
  "scripts/make-shortcut.ps1",
  "start-agent-pi.cmd",
  "start-gui.cmd",
];

test("windows scripts contain no non-ASCII bytes", () => {
  for (const rel of WINDOWS_SCRIPTS) {
    const p = join(ROOT, rel);
    if (!existsSync(p)) continue;
    const bytes = readFileSync(p);
    const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    const offenders: string[] = [];
    let line = 1;
    for (let i = start; i < bytes.length; i++) {
      if (bytes[i] === 0x0a) line++;
      if (bytes[i] > 0x7f) offenders.push(`line ${line} byte 0x${bytes[i].toString(16)}`);
    }
    assert.deepEqual(offenders, [], `${rel} must be ASCII only; found ${offenders.slice(0, 5).join(", ")}`);
  }
});

test("every powershell script carries a UTF-8 BOM", () => {
  for (const rel of WINDOWS_SCRIPTS.filter((f) => f.endsWith(".ps1"))) {
    const p = join(ROOT, rel);
    if (!existsSync(p)) continue;
    const b = readFileSync(p);
    assert.ok(
      b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf,
      `${rel} needs a UTF-8 BOM or PowerShell 5.1 decodes it as cp1252`,
    );
  }
});

test("setup does not invoke npm, whose shim the default execution policy blocks", () => {
  const p = join(ROOT, "scripts/setup.ps1");
  if (!existsSync(p)) return;
  const body = readFileSync(p, "utf8");
  const calls = body.split("\n").filter((l) => /^\s*(&\s*)?npm\b/.test(l));
  assert.deepEqual(calls, [], "call node directly: npm.ps1 is blocked by a stock Windows execution policy");
});

test("quotes in the windows scripts are balanced per line", () => {
  for (const rel of WINDOWS_SCRIPTS) {
    const p = join(ROOT, rel);
    if (!existsSync(p)) continue;
    const lines = readFileSync(p, "utf8").split(/\r?\n/);
    lines.forEach((l, i) => {
      if (l.trimStart().startsWith("#") || l.trimStart().toUpperCase().startsWith("REM")) return;
      const dq = (l.match(/"/g) ?? []).length;
      assert.equal(dq % 2, 0, `${rel}:${i + 1} has an odd number of double quotes: ${l.trim().slice(0, 70)}`);
    });
  }
});

test("line endings are declared, so a Windows clone cannot break the shell scripts", () => {
  const p = join(ROOT, ".gitattributes");
  assert.ok(existsSync(p), ".gitattributes must exist: a Windows checkout otherwise CRLFs setup.sh");
  const body = readFileSync(p, "utf8");
  for (const rule of [/\*\.sh\s+text\s+eol=lf/, /\*\.ps1\s+text\s+eol=crlf/, /\*\.cmd\s+text\s+eol=crlf/]) {
    assert.match(body, rule, `.gitattributes is missing a rule matching ${rule}`);
  }
});

test("build output is never tracked", () => {
  // A 190MB push that dies on an HTTP 408 is a confusing way to discover
  // that the installer went into the commit.
  const body = readFileSync(join(ROOT, ".gitignore"), "utf8");
  for (const rule of [/^\/dist\/$/m, /^desktop\/dist\/$/m, /^\*\.exe$/m, /^node_modules\/$/m]) {
    assert.match(body, rule, `.gitignore needs a rule matching ${rule}`);
  }
});

test("nothing large or binary is actually tracked in the repo", () => {
  const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);

  const binary = files.filter((f) => /\.(exe|dll|blockmap|nupkg|7z|zip|node|asar)$/i.test(f));
  assert.deepEqual(binary, [], `binary artifacts must not be tracked: ${binary.join(", ")}`);

  const heavy = files
    .map((f) => {
      try {
        return { f, size: statSync(join(ROOT, f)).size };
      } catch {
        return { f, size: 0 };
      }
    })
    .filter((x) => x.size > 1_000_000);
  assert.deepEqual(heavy.map((h) => h.f), [], `no tracked file should exceed 1MB: ${JSON.stringify(heavy)}`);
});
