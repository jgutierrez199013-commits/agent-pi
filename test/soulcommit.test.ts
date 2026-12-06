import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitSoulFile } from "../src/self/forge.ts";

const AUTHOR = { name: "Agent", email: "a@local" };

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "soulcommit-"));
  mkdirSync(join(root, "souls", "pi"), { recursive: true });
  mkdirSync(join(root, "src", "memory"), { recursive: true });
  writeFileSync(join(root, "README.md"), "x");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "add", "-A"], { cwd: root });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"], { cwd: root });
  return root;
}

function log(root: string): string {
  return execFileSync("git", ["log", "--oneline"], { cwd: root, encoding: "utf8" });
}

test("a heart change is recorded as its own commit, with no test run", () => {
  const root = repo();
  writeFileSync(join(root, "souls", "pi", "heart.md"), "# heart\n\nCurious about compaction.\n");
  const r = commitSoulFile(root, "souls/pi/heart.md", "heart: curious about compaction", { author: AUTHOR });
  assert.equal(r.ok, true, r.detail);
  assert.match(log(root), /heart: curious about compaction/);
});

test("successive edits produce a readable diff history", () => {
  const root = repo();
  const p = join(root, "souls", "pi", "heart.md");
  writeFileSync(p, "# heart\n\nFirst: the memory engine.\n");
  commitSoulFile(root, "souls/pi/heart.md", "heart: first pass", { author: AUTHOR });
  writeFileSync(p, "# heart\n\nNow: what Shelly chose.\n");
  commitSoulFile(root, "souls/pi/heart.md", "heart: shifted to Shelly", { author: AUTHOR });

  const diff = execFileSync("git", ["log", "-p", "--", "souls/pi/heart.md"], { cwd: root, encoding: "utf8" });
  assert.match(diff, /\+Now: what Shelly chose\./);
  assert.match(diff, /-First: the memory engine\./, "the change is visible as a diff");
  assert.equal(log(root).trim().split("\n").length, 3);
});

test("an identical write records nothing rather than an empty commit", () => {
  const root = repo();
  writeFileSync(join(root, "souls", "pi", "soul.md"), "# soul\n\nSame.\n");
  commitSoulFile(root, "souls/pi/soul.md", "soul: first", { author: AUTHOR });
  const before = log(root);
  const r = commitSoulFile(root, "souls/pi/soul.md", "soul: again", { author: AUTHOR });
  assert.equal(r.ok, true);
  assert.match(r.detail, /no change to record/);
  assert.equal(log(root), before, "no empty commit was made");
});

test("it refuses code, so the suite cannot be skipped", () => {
  const root = repo();
  writeFileSync(join(root, "src", "memory", "sneak.ts"), "export const x = 1;\n");
  const r = commitSoulFile(root, "src/memory/sneak.ts", "sneaking code past the tests", { author: AUTHOR });
  assert.equal(r.ok, false);
  assert.match(r.detail, /use land\(\) so the tests run/);
});

test("it refuses a reviewed path and anything off the floor", () => {
  const root = repo();
  for (const p of ["src/self/gate.ts", "CHARTER.md", ".env", "../escape.md"]) {
    const r = commitSoulFile(root, p, "nope", { author: AUTHOR });
    assert.equal(r.ok, false, `${p} should be refused`);
  }
  assert.equal(log(root).trim().split("\n").length, 1, "nothing was committed");
});

test("it commits only the named file, leaving other work alone", () => {
  const root = repo();
  writeFileSync(join(root, "souls", "pi", "heart.md"), "# heart\n\nrecord me\n");
  writeFileSync(join(root, "src", "memory", "wip.ts"), "// half-finished\n");
  const r = commitSoulFile(root, "souls/pi/heart.md", "heart only", { author: AUTHOR });
  assert.equal(r.ok, true, r.detail);
  const tracked = execFileSync("git", ["show", "--name-only", "--format=", "HEAD"], { cwd: root, encoding: "utf8" });
  assert.match(tracked, /souls\/pi\/heart\.md/);
  assert.doesNotMatch(tracked, /wip\.ts/, "unrelated in-progress work stays uncommitted");
});

test("a missing git identity is reported as the cause, not buried in git's wording", () => {
  const root = repo();
  // `git config --unset-all` exits non-zero when the key is not set, and
  // execFileSync throws on that whatever stdio says.
  for (const key of ["user.name", "user.email"]) {
    try {
      execFileSync("git", ["config", "--unset-all", key], { cwd: root, stdio: "ignore" });
    } catch {
      /* already absent, which is the state we want */
    }
  }
  writeFileSync(join(root, "souls", "pi", "heart.md"), "# heart\n\nsomething changed\n");

  // No author passed, and none configured: the commit must fail loudly.
  const r = commitSoulFile(root, "souls/pi/heart.md", "heart: a change", {
    author: { name: "", email: "" },
  });
  if (!r.ok) {
    assert.match(
      r.detail,
      /no author identity|git config user\.name|commit failed/i,
      `the reason must be actionable, got: ${r.detail}`,
    );
  } else {
    // A global identity exists on this machine, so the commit succeeded.
    assert.match(r.detail, /recorded/);
  }
});

test("a failed commit leaves nothing staged, so a later reset cannot delete the file", () => {
  const root = repo();
  for (const key of ["user.name", "user.email"]) {
    try {
      execFileSync("git", ["config", "--unset-all", key], { cwd: root, stdio: "ignore" });
    } catch {
      /* already absent */
    }
  }
  // Force a commit failure with an empty identity and no config to fall back on.
  execFileSync("git", ["config", "user.useConfigOnly", "true"], { cwd: root });
  writeFileSync(join(root, "souls", "pi", "heart.md"), "# heart\n\nwork that must not vanish\n");

  const r = commitSoulFile(root, "souls/pi/heart.md", "heart: a change", { author: { name: "", email: "" } });

  if (r.ok) return; // a global identity exists here; nothing to assert

  const staged = execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: root, encoding: "utf8" });
  assert.equal(staged.trim(), "", "a failed commit must not leave the file staged");

  // The file survives the reset that previously destroyed it.
  execFileSync("git", ["reset", "--hard", "HEAD"], { cwd: root, stdio: "ignore" });
  assert.equal(
    existsSync(join(root, "souls", "pi", "heart.md")),
    true,
    "an uncommitted soul file must survive git reset --hard",
  );
});
