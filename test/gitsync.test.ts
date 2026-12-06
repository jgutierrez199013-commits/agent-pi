import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blocked, parsePorcelain, sync, status } from "../pi/faculties/git-sync.ts";

const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" });

function pair() {
  const base = mkdtempSync(join(tmpdir(), "gitsync-"));
  const bare = join(base, "bare.git");
  const work = join(base, "work");
  execFileSync("git", ["init", "--bare", "-b", "main", bare]);
  execFileSync("git", ["clone", bare, work], { stdio: "ignore" });
  g(work, "config", "user.name", "T");
  g(work, "config", "user.email", "t@local");
  writeFileSync(join(work, "a.txt"), "1");
  g(work, "add", "-A");
  g(work, "commit", "-m", "init");
  g(work, "push", "-u", "origin", "HEAD:main");
  return { bare, work };
}

test("parsePorcelain handles renames and untracked", () => {
  const c = parsePorcelain(" M a.txt\n?? b.txt\nR  old -> new\n");
  assert.deepEqual(c.map((x) => x.path), ["a.txt", "b.txt", "new"]);
});

test("blocked flags secrets and big files, allows deletions", () => {
  const out = blocked(
    [
      { code: "??", path: "souls/x/keys.json" },
      { code: "??", path: "owner.local.md" },
      { code: "??", path: "big.bin" },
      { code: " D", path: ".env" },
      { code: " M", path: "src/ok.ts" },
    ],
    (p) => (p === "big.bin" ? 6 * 1024 * 1024 : 10),
  );
  assert.deepEqual(out.map((o) => o.path), ["souls/x/keys.json", "owner.local.md", "big.bin"]);
});

test("sync commits and pushes; clean tree is a no-op", () => {
  const { work, bare } = pair();
  writeFileSync(join(work, "b.txt"), "2");
  const r = sync(work, { message: "add b" });
  assert.match(r, /committed 1 file/);
  assert.match(r, /pushed/);
  assert.match(g(bare, "log", "--oneline", "main"), /add b/);
  assert.match(status(work), /0 ahead, 0 behind/);
  assert.match(sync(work, {}), /nothing to commit/);
});

test("sync refuses a secret and changes nothing", () => {
  const { work } = pair();
  writeFileSync(join(work, "keys.json"), "{}");
  const r = sync(work, {});
  assert.match(r, /REFUSED/);
  assert.equal(g(work, "log", "--oneline").trim().split("\n").length, 1);
});

test("dryRun touches nothing", () => {
  const { work } = pair();
  writeFileSync(join(work, "c.txt"), "3");
  assert.match(sync(work, { dryRun: true }), /would commit 1/);
  assert.match(g(work, "status", "--porcelain"), /\?\? c.txt/);
});

test("conflicting pull aborts the rebase and pushes nothing", () => {
  const { work, bare } = pair();
  const other = join(mkdtempSync(join(tmpdir(), "gitsync-o-")), "o");
  execFileSync("git", ["clone", bare, other], { stdio: "ignore" });
  g(other, "config", "user.name", "O");
  g(other, "config", "user.email", "o@local");
  writeFileSync(join(other, "a.txt"), "theirs");
  g(other, "commit", "-am", "theirs");
  g(other, "push");
  writeFileSync(join(work, "a.txt"), "mine");
  const r = sync(work, { message: "mine" });
  assert.match(r, /rebase aborted/);
  assert.doesNotMatch(g(work, "status"), /rebase in progress/);
  assert.doesNotMatch(g(bare, "log", "--oneline", "main"), /mine/);
});
