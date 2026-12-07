import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * Characters from outside the Latin script have slipped into this repo
 * twice: a Devanagari digit (U+0968) inside a hex colour, which rendered
 * as a broken swatch, and a Cyrillic word inside an English error
 * string. Both were written by a model, both read as ordinary text at a
 * glance, and neither broke a test.
 *
 * Typographic punctuation and the window's own icon glyphs are
 * deliberate. Anything beyond them is almost certainly a slip.
 *
 * Written with escapes rather than the characters themselves, so this
 * file does not flag itself.
 */
const ALLOWED = new Set([
  "\u2014", "\u2013",                     // em dash, en dash
  "\u2026",                               // ellipsis
  "\u2018", "\u2019",                     // single quotes
  "\u201c", "\u201d",                     // double quotes
  "\u00b0", "\u00b7",                     // degree, middle dot
  "\u2192",                               // right arrow
  "\u00a9", "\u00ae",                     // (c), (r)
  "\u2713",                               // check mark
  "\ufeff",                               // BOM, required on the PowerShell scripts
  "\u27f3", "\u2699", "\u2715",           // restart / settings / close, in the titlebar
]);

/**
 * Tracked AND new-but-not-ignored files.
 *
 * `git ls-files` alone lists only what is committed, and the files most
 * likely to carry a slip are the ones just written and not yet committed
 * — this scan was blind to exactly the file whose Cyrillic prompted it.
 */
function tracked(): string[] {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .filter((f) => /\.(ts|mjs|cjs|js|json|css|html|md|ps1|cmd|yml|yaml)$/.test(f));
}

test("no stray non-Latin characters in tracked files", () => {
  const offences: string[] = [];
  for (const file of tracked()) {
    const body = readFileSync(file, "utf8");
    const lines = body.split(/\r?\n/);
    lines.forEach((line, i) => {
      for (const ch of line) {
        if (ch.charCodeAt(0) < 0x80) continue;
        if (ALLOWED.has(ch)) continue;
        offences.push(
          `${file}:${i + 1} U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")} in: ${line.trim().slice(0, 80)}`,
        );
      }
    });
  }
  assert.deepEqual(offences, [], `stray characters:\n${offences.join("\n")}`);
});

test("the scan actually looks at files, so it cannot pass by finding none", () => {
  const files = tracked();
  assert.ok(files.length > 30, `expected the tracked tree, found ${files.length}`);
  assert.ok(files.includes("pi/faculties/reach.ts"));
});
