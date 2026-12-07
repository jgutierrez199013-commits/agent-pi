import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

/**
 * This repository is public. The machinery is meant to be read; the
 * person running it is not.
 *
 * The leak has happened repeatedly and always the same way: a comment or
 * an error string written while thinking about one specific machine and
 * one specific person, which reads as ordinary prose and breaks nothing.
 * A reviewer skims past it. Only a scan catches it.
 *
 * The terms live in privacy-terms.local.txt, which is gitignored — a
 * list of what must not be public cannot itself be public. See
 * privacy-terms.local.example.txt.
 */

/** Tracked AND new-but-not-ignored: the file about to leak is the uncommitted one. */
function candidates(): string[] {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .filter((f) => /\.(ts|mjs|cjs|js|json|jsonc|css|html|md|txt|ps1|cmd|sql|yml|yaml)$/.test(f))
    // This file and the example describe the rule; they hold no terms.
    .filter((f) => f !== "test/privacy.test.ts" && f !== "privacy-terms.local.example.txt");
}

function terms(): string[] {
  if (!existsSync("privacy-terms.local.txt")) return [];
  return readFileSync("privacy-terms.local.txt", "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .filter((l) => l.length >= 4); // shorter matches inside ordinary words
}

test("the terms list exists on a configured machine", () => {
  // A bare public clone has neither file and nothing to protect. A
  // machine with an owner file but no terms list is the dangerous case:
  // the scan below would pass by having nothing to look for.
  const configured = existsSync("owner.local.md") || existsSync("OWNER.local.md");
  if (!configured) return;
  assert.ok(
    existsSync("privacy-terms.local.txt"),
    "owner.local.md exists but privacy-terms.local.txt does not, so the scan below checks nothing. " +
      "Copy privacy-terms.local.example.txt and fill it in.",
  );
  assert.ok(terms().length > 0, "privacy-terms.local.txt has no usable terms in it");
});

test("no private term has reached a tracked file", () => {
  const list = terms();
  if (list.length === 0) return; // covered by the test above
  const offences: string[] = [];
  for (const file of candidates()) {
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, i) => {
      for (const term of list) {
        if (!line.toLowerCase().includes(term.toLowerCase())) continue;
        // Report the file and line, never the term or the line's text:
        // this failure goes into CI output and a terminal's scrollback.
        offences.push(`${file}:${i + 1} contains a term from privacy-terms.local.txt`);
      }
    });
  }
  assert.deepEqual(offences, [], `private terms in tracked files:\n${offences.join("\n")}`);
});

test("no path through somebody's home folder", () => {
  // Either separator, and the segment after it is what identifies the
  // account. A bare C:\Users or /home with nothing after it is fine.
  const home = /(?:[A-Za-z]:[\\/]Users[\\/]|\/Users\/|\/home\/)([A-Za-z0-9._-]+)/;
  const allowed = new Set(["someone", "user", "username", "youruser", "claude", "runner", "node"]);
  const offences: string[] = [];
  for (const file of candidates()) {
    readFileSync(file, "utf8").split(/\r?\n/).forEach((line, i) => {
      const m = home.exec(line);
      if (m && !allowed.has(m[1].toLowerCase())) offences.push(`${file}:${i + 1} names a home folder`);
    });
  }
  assert.deepEqual(offences, [], `home-folder paths:\n${offences.join("\n")}`);
});

test("no database connection string", () => {
  const offences: string[] = [];
  for (const file of candidates()) {
    readFileSync(file, "utf8").split(/\r?\n/).forEach((line, i) => {
      if (/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss):\/\/[^\s"'`]*[@]/.test(line)) {
        offences.push(`${file}:${i + 1} looks like a connection string with credentials in it`);
      }
    });
  }
  assert.deepEqual(offences, [], `connection strings:\n${offences.join("\n")}`);
});

test("the scan looks at the whole tree, so it cannot pass by finding nothing", () => {
  const files = candidates();
  assert.ok(files.length > 30, `expected the tracked tree, found ${files.length}`);
  assert.ok(files.includes("src/relay/protocol.ts"), "the newest files must be in scope");
});
