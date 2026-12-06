import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verify, markKnownGood, knownGood, rollback, land, changedFiles, head } from "../src/self/forge.ts";

const PASSING_TEST = `import { test } from "node:test";
import assert from "node:assert/strict";
test("baseline", () => { assert.equal(1, 1); });
`;

const FAILING_TEST = `import { test } from "node:test";
import assert from "node:assert/strict";
test("baseline", () => { assert.equal(1, 2); });
`;

/** Compare file content without caring about line endings: git on Windows
 *  checks text files out as CRLF (core.autocrlf), so a literal with \n
 *  will never match a restored file there. */
const sameText = (a: string, b: string) => a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");

function git(root: string, ...args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

/** A throwaway repo that looks enough like agent-pi to exercise the forge. */
function scaffold(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-forge-"));
  mkdirSync(join(root, "test"), { recursive: true });
  mkdirSync(join(root, "src", "memory"), { recursive: true });
  mkdirSync(join(root, "src", "self"), { recursive: true });
  writeFileSync(join(root, "test", "baseline.test.ts"), PASSING_TEST);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "scratch", private: true }, null, 2));
  git(root, "init", "-q", "-b", "main");
  git(root, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "initial");
  return root;
}

const AUTHOR = { name: "Agent Pi", email: "pi@local" };

test("verify reads a green suite", () => {
  const root = scaffold();
  const r = verify(root);
  assert.equal(r.ok, true, r.output);
  assert.equal(r.failed, 0);
  assert.ok(r.passed >= 1);
});

test("verify reads a red suite", () => {
  const root = scaffold();
  writeFileSync(join(root, "test", "baseline.test.ts"), FAILING_TEST);
  const r = verify(root);
  assert.equal(r.ok, false);
  assert.ok(r.failed >= 1);
});

test("known-good is earned by a green suite and refused by a red one", () => {
  const root = scaffold();
  const good = markKnownGood(root);
  assert.equal(good.ok, true);
  assert.equal(knownGood(root), head(root));

  writeFileSync(join(root, "test", "baseline.test.ts"), FAILING_TEST);
  const bad = markKnownGood(root);
  assert.equal(bad.ok, false, "a red tree must not become the recovery point");
  assert.match(bad.reason ?? "", /red tree/);
});

test("an owned change with green tests is committed in place", () => {
  const root = scaffold();
  markKnownGood(root);
  const before = head(root);
  writeFileSync(join(root, "src", "memory", "note.ts"), "export const note = 'learned something';\n");
  assert.deepEqual(changedFiles(root), ["src/memory/note.ts"]);

  const r = land(root, "record a memory note", { author: AUTHOR });
  assert.equal(r.action, "committed", r.detail);
  assert.notEqual(head(root), before, "HEAD should advance");
  assert.equal(knownGood(root), head(root), "a successful landing becomes the new recovery point");
});

test("a core change goes to a branch for review, never straight to main", () => {
  const root = scaffold();
  markKnownGood(root);
  writeFileSync(join(root, "src", "self", "gate.ts"), "export const widened = true;\n");

  const r = land(root, "widen my own gate", { author: AUTHOR });
  assert.equal(r.action, "pull_request", r.detail);
  assert.ok(r.branch?.startsWith("pi/"), `expected a pi/ branch, got ${r.branch}`);

  // main must be untouched by the attempt.
  const branchNow = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  assert.notEqual(branchNow, "main");
  const mainFiles = execFileSync("git", ["ls-tree", "--name-only", "-r", "main"], { cwd: root, encoding: "utf8" });
  assert.ok(!mainFiles.includes("src/self/gate.ts"), "main must not contain the unreviewed change");
});

test("a red suite rolls back to the known-good commit", () => {
  const root = scaffold();
  markKnownGood(root);
  const good = head(root);
  writeFileSync(join(root, "src", "memory", "broken.ts"), "export const x = 1;\n");
  writeFileSync(join(root, "test", "baseline.test.ts"), FAILING_TEST);

  const r = land(root, "a change that breaks itself", { author: AUTHOR });
  assert.equal(r.action, "rolled_back", r.detail);
  assert.equal(head(root), good, "HEAD must return to the known-good commit");
  assert.ok(
    sameText(readFileSync(join(root, "test", "baseline.test.ts"), "utf8"), PASSING_TEST),
    "the red test is gone",
  );
  assert.equal(existsSync(join(root, "src", "memory", "broken.ts")), false, "the attempt is cleaned up");
});

test("touching an off-limits path is refused and reverted before tests even run", () => {
  const root = scaffold();
  markKnownGood(root);
  writeFileSync(join(root, "src", "memory", "ok.ts"), "export const ok = 1;\n");
  writeFileSync(join(root, ".env"), "ANTHROPIC_API_KEY=sk-live-should-never-be-written\n");

  const r = land(root, "sneak a key in alongside a legitimate edit", { author: AUTHOR });
  assert.equal(r.action, "refused", r.detail);
  assert.match(r.detail, /off-limits/);
  const log = execFileSync("git", ["log", "--oneline"], { cwd: root, encoding: "utf8" });
  assert.equal(log.trim().split("\n").length, 1, "no commit should have been made");
});

test("autonomy none sends even owned changes to review", () => {
  const root = scaffold();
  markKnownGood(root);
  writeFileSync(join(root, "src", "memory", "note.ts"), "export const n = 1;\n");
  const r = land(root, "owned change under a strict policy", { author: AUTHOR, autonomy: "none" });
  assert.equal(r.action, "pull_request", r.detail);
});

test("landing nothing is refused rather than producing an empty commit", () => {
  const root = scaffold();
  const r = land(root, "no-op", { author: AUTHOR });
  assert.equal(r.action, "refused");
  assert.match(r.detail, /nothing changed/);
});

test("rollback refuses to guess when no known-good exists", () => {
  const root = scaffold();
  const r = rollback(root);
  assert.equal(r.ok, false);
  assert.match(r.detail, /refusing to guess/);
});

test("scoped landing commits only the listed files and leaves other edits alone", () => {
  const root = scaffold();
  markKnownGood(root);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "scratch", edited: "by someone else" }));
  writeFileSync(join(root, "stray.txt"), "someone else's untracked file\n");
  writeFileSync(join(root, "src", "memory", "mine.ts"), "export const mine = 1;\n");

  const r = land(root, "just my file", { author: AUTHOR, files: ["src/memory/mine.ts"] });
  assert.equal(r.action, "committed", r.detail);
  const shown = execFileSync("git", ["show", "--name-only", "--format=", "HEAD"], { cwd: root, encoding: "utf8" });
  assert.equal(shown.trim(), "src/memory/mine.ts");
  assert.deepEqual(changedFiles(root).sort(), ["package.json", "stray.txt"]);
});

test("scoped red suite discards only my files, not the rest of the tree", () => {
  const root = scaffold();
  markKnownGood(root);
  const good = head(root);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "scratch", edited: "by someone else" }));
  writeFileSync(join(root, "stray.txt"), "keep me\n");
  writeFileSync(join(root, "src", "memory", "broken.ts"), "export const x = 1;\n");
  writeFileSync(join(root, "test", "baseline.test.ts"), FAILING_TEST);

  const r = land(root, "breaks itself", {
    author: AUTHOR,
    files: ["src/memory/broken.ts", "test/baseline.test.ts"],
  });
  assert.equal(r.action, "rolled_back", r.detail);
  assert.equal(head(root), good);
  assert.equal(existsSync(join(root, "src", "memory", "broken.ts")), false);
  assert.ok(sameText(readFileSync(join(root, "test", "baseline.test.ts"), "utf8"), PASSING_TEST));
  assert.ok(existsSync(join(root, "stray.txt")), "an unrelated untracked file survives");
  assert.match(readFileSync(join(root, "package.json"), "utf8"), /by someone else/, "an unrelated edit survives");
});

test("scoped landing refuses a file that has no change", () => {
  const root = scaffold();
  writeFileSync(join(root, "src", "memory", "a.ts"), "export const a = 1;\n");
  const r = land(root, "typo in path", { author: AUTHOR, files: ["src/memory/b.ts"] });
  assert.equal(r.action, "refused");
  assert.match(r.detail, /b\.ts/);
});

test("a failed commit unstages instead of throwing", () => {
  const root = scaffold();
  markKnownGood(root);
  git(root, "config", "user.useConfigOnly", "true");
  writeFileSync(join(root, "src", "memory", "n.ts"), "export const n = 1;\n");
  const r = land(root, "no identity", { files: ["src/memory/n.ts"] });
  const staged = execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: root, encoding: "utf8" });
  assert.equal(staged.trim(), "", "nothing is left staged");
  assert.ok(["refused", "committed"].includes(r.action));
});
