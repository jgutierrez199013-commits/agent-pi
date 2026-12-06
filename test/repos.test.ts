import { test } from "node:test";
import assert from "node:assert/strict";
import { join, sep } from "node:path";
import { checkRepoName, resolveInRepo, repoPath } from "../src/repos/pull.ts";

const cfg = { workspace: "/var/agent-pi/repos", allowedOwners: ["example-owner"] };

test("an allowlisted owner/repo is accepted", () => {
  assert.equal(checkRepoName(cfg, "example-owner/some-repo").ok, true);
});

test("an unlisted owner is refused", () => {
  const r = checkRepoName(cfg, "someone-else/malicious-repo");
  assert.equal(r.ok, false);
  assert.match(r.reason ?? "", /not in the allowlist/);
});

test("urls, wildcards and paths are refused as repo names", () => {
  for (const bad of [
    "https://github.com/owner/repo",
    "git@github.com:owner/repo.git",
    "owner/repo/../../etc",
    "owner/*",
    "owner",
    "owner/repo extra",
    "../../etc/passwd",
    "",
  ]) {
    assert.equal(checkRepoName(cfg, bad).ok, false, `${JSON.stringify(bad)} should be refused`);
  }
});

test("repo paths are flattened so one repo cannot nest inside another", () => {
  // Built with join() rather than a literal: the separator is native, and
  // asserting a forward slash would only ever pass on POSIX.
  assert.equal(
    repoPath(cfg, "example-owner/other-repo"),
    join(cfg.workspace, "example-owner__other-repo"),
  );
  assert.ok(!repoPath(cfg, "example-owner/other-repo").includes(`other-repo${sep}`), "no nesting");
});

test("reads cannot escape the cloned repo", () => {
  for (const bad of ["../../../etc/passwd", "/etc/shadow", "src/../../../../root/.ssh/id_rsa"]) {
    const r = resolveInRepo(cfg, "example-owner/other-repo", bad);
    assert.equal(r.ok, false, `${bad} should be refused`);
  }
});

test("git internals are not readable", () => {
  const r = resolveInRepo(cfg, "example-owner/other-repo", ".git/config");
  assert.equal(r.ok, false);
  assert.match(r.reason ?? "", /git internals/);
});

test("an ordinary source path inside the repo resolves", () => {
  const r = resolveInRepo(cfg, "example-owner/other-repo", "core/memory.py");
  assert.equal(r.ok, true);
  // Normalize separators: abs is native, so this has to hold on both.
  assert.ok(r.abs?.replace(/\\/g, "/").endsWith("example-owner__other-repo/core/memory.py"));
});
