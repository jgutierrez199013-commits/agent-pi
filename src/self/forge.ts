/**
 * The forge: how Agent Pi actually changes itself.
 *
 * The sequence is always the same, and the order is the whole point:
 *
 *   1. mark the current commit known-good (tests must pass to earn it)
 *   2. write the change
 *   3. verify  — run the suite
 *   4. if green and every touched path is OWN, commit it
 *      if green and anything is CORE, open a pull request with the diff
 *      if red, roll back to the known-good commit and record why
 *
 * Step 4's rollback is what makes self-modification survivable. An agent
 * that edits its own running code with no checkpoint eventually ships a
 * patch that stops it from being able to ship patches, and then there is
 * no agent left to fix it. The checkpoint is not a restriction on
 * autonomy; it is the precondition for having any.
 *
 * All git/gh invocations use execFileSync with an argument array and no
 * shell, because commit messages and branch names are model-generated.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { classifyAll, classify, type Verdict, type Autonomy } from "./gate.ts";

export type RunResult = { ok: boolean; stdout: string; stderr: string };

export type VerifyReport = {
  ok: boolean;
  output: string;
  passed: number;
  failed: number;
};

export type LandReport = {
  action: "committed" | "pull_request" | "rolled_back" | "refused";
  detail: string;
  verdicts: Verdict[];
  verify?: VerifyReport;
  branch?: string;
  prUrl?: string;
};

/**
 * The recovery checkpoint lives inside .git/ on purpose.
 *
 * Kept in the working tree it would show up as an untracked file on every
 * `git status`, get classified by the gate as unclassified-therefore-core,
 * and quietly block every owned commit the agent tried to make. Inside
 * .git/ it is invisible to status, untouched by `git clean`, and never
 * committed — the same place git keeps ORIG_HEAD.
 */
const KNOWN_GOOD = join(".git", "pi-known-good");

/**
 * Environment for a nested `node --test` run.
 *
 * Node's test runner exports NODE_TEST_CONTEXT, and a child test runner
 * that inherits it switches to a different reporter, so the TAP summary
 * disappears and the result looks like a failure. NODE_OPTIONS can
 * similarly inject flags that change the output. Both are stripped so a
 * verification run reports the same way wherever Pi was launched from.
 */
function cleanTestEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  return env;
}

function run(cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): RunResult {
  try {
    const stdout = execFileSync(cmd, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10 * 60_000,
      maxBuffer: 32 * 1024 * 1024,
      ...(env ? { env } : {}),
    });
    return { ok: true, stdout: stdout ?? "", stderr: "" };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, stdout: e.stdout ?? "", stderr: e.stderr ?? e.message ?? "unknown failure" };
  }
}

export function head(root: string): string | null {
  const r = run("git", ["rev-parse", "HEAD"], root);
  return r.ok ? r.stdout.trim() : null;
}

export function currentBranch(root: string): string | null {
  const r = run("git", ["rev-parse", "--abbrev-ref", "HEAD"], root);
  return r.ok ? r.stdout.trim() : null;
}

export function changedFiles(root: string): string[] {
  const r = run("git", ["status", "--porcelain=v1", "--untracked-files=all"], root);
  if (!r.ok) return [];
  return r.stdout
    .split("\n")
    .map((l) => l.slice(3).trim())
    .filter(Boolean)
    // Rename entries look like "old -> new"; keep the destination.
    .map((p) => (p.includes(" -> ") ? p.split(" -> ")[1] : p))
    .map((p) => p.replace(/^"|"$/g, ""));
}

/** Run the test suite. This is the only thing that earns a commit. */
export function verify(root: string): VerifyReport {
  const r = run(
    "node",
    [
      "--no-warnings",
      "--test",
      // Pin the reporter: the default varies with the parent process.
      "--test-reporter=tap",
      "--experimental-strip-types",
      "test/*.test.ts",
    ],
    root,
    cleanTestEnv(),
  );
  const output = (r.stdout + "\n" + r.stderr).trim();
  const passMatch = output.match(/^# pass (\d+)$/m);
  const failMatch = output.match(/^# fail (\d+)$/m);
  const passed = passMatch ? Number(passMatch[1]) : 0;
  const failed = failMatch ? Number(failMatch[1]) : r.ok ? 0 : 1;
  return { ok: r.ok && failed === 0 && passed > 0, output: output.slice(-8000), passed, failed };
}

export function markKnownGood(root: string): { ok: boolean; sha?: string; reason?: string } {
  const report = verify(root);
  if (!report.ok) {
    return { ok: false, reason: `refusing to mark a red tree as known-good (${report.failed} failing)` };
  }
  const sha = head(root);
  if (!sha) return { ok: false, reason: "not a git repository, or no commits yet" };
  writeFileSync(join(root, KNOWN_GOOD), sha + "\n", "utf8");
  return { ok: true, sha };
}

export function knownGood(root: string): string | null {
  const p = join(root, KNOWN_GOOD);
  if (!existsSync(p)) return null;
  const sha = readFileSync(p, "utf8").trim();
  return /^[0-9a-f]{7,40}$/.test(sha) ? sha : null;
}

/** Return to the last commit whose tests passed, discarding the attempt. */
export function rollback(root: string): { ok: boolean; detail: string } {
  const sha = knownGood(root);
  if (!sha) return { ok: false, detail: "no known-good commit recorded; refusing to guess" };
  const reset = run("git", ["reset", "--hard", sha], root);
  if (!reset.ok) return { ok: false, detail: `reset failed: ${reset.stderr}` };
  run("git", ["clean", "-fd", "src", "test", "pi", "docs"], root);
  return { ok: true, detail: `rolled back to known-good ${sha.slice(0, 8)}` };
}

/** Normalise a caller-supplied path the way `git status` reports it. */
function normPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * Undo the attempt for these paths only: tracked files go back to HEAD
 * (and are unstaged), untracked ones are deleted. Everything else in the
 * working tree - other people's uncommitted edits - is left alone.
 */
function discardPaths(root: string, paths: string[]): void {
  for (const p of paths) {
    const tracked = run("git", ["ls-files", "--error-unmatch", "--", p], root).ok;
    if (tracked) {
      run("git", ["reset", "-q", "HEAD", "--", p], root);
      run("git", ["checkout", "HEAD", "--", p], root);
    } else {
      rmSync(join(root, p), { force: true, recursive: true });
    }
  }
}

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "change"
  );
}

/**
 * Land whatever is currently uncommitted, according to the gate.
 * `allowCommit` is the operator switch: when false, even OWN changes go
 * to a pull request instead of being committed.
 *
 * `options.files` scopes the landing to exactly those paths. Only they are
 * classified, staged, committed, and - if the suite is red or the attempt
 * is refused - discarded. Anything else uncommitted in the tree belongs to
 * someone else and is never touched. Without `files` the old behaviour
 * applies (every changed file), which is only safe on a tree that is
 * entirely the agent's own; the pi_self_land tool always passes `files`.
 */
export function land(
  root: string,
  message: string,
  options: { autonomy?: Autonomy; author?: { name: string; email: string }; files?: string[] } = {},
): LandReport {
  const allChanged = changedFiles(root);
  const scoped = options.files !== undefined;
  let files = allChanged;
  if (scoped) {
    const want = new Set(options.files!.map(normPath));
    files = allChanged.filter((f) => want.has(f));
    const missing = [...want].filter((f) => !allChanged.includes(f));
    if (missing.length > 0) {
      return {
        action: "refused",
        detail: `not changed (or not found), so not landed: ${missing.join(", ")}`,
        verdicts: [],
      };
    }
  }
  if (files.length === 0) {
    return { action: "refused", detail: "nothing changed", verdicts: [] };
  }

  const autonomy: Autonomy = options.autonomy ?? "own";
  const { verdicts, mayCommit, blocked } = classifyAll(root, files, autonomy);

  const offLimits = blocked.filter((v) => v.zone === "off");
  if (offLimits.length > 0) {
    const names = offLimits.map((v) => v.path).join(", ");
    if (scoped) discardPaths(root, files);
    else run("git", ["checkout", "--", "."], root);
    return {
      action: "refused",
      detail: `refused and reverted: touched off-limits paths (${names})`,
      verdicts,
    };
  }

  const report = verify(root);
  if (!report.ok) {
    let back: { ok: boolean; detail: string };
    if (scoped) {
      discardPaths(root, files);
      back = { ok: true, detail: `discarded ${files.length} file(s) from this attempt; other changes left alone` };
    } else {
      back = rollback(root);
    }
    return {
      action: "rolled_back",
      detail: `tests failed (${report.failed} failing); ${back.detail}`,
      verdicts,
      verify: report,
    };
  }

  // Empty strings (the config default) must not override the checkout's own identity.
  const authorArgs = options.author?.name && options.author.email
    ? ["-c", `user.name=${options.author.name}`, "-c", `user.email=${options.author.email}`]
    : [];

  const canCommitDirectly = mayCommit;
  const branch = `pi/${slugify(message)}-${Date.now().toString(36)}`;

  if (!canCommitDirectly) {
    const made = run("git", ["checkout", "-b", branch], root);
    if (!made.ok) {
      return { action: "refused", detail: `could not create branch: ${made.stderr}`, verdicts, verify: report };
    }
  }

  run("git", scoped ? ["add", "--", ...files] : ["add", "-A"], root);
  const commit = run(
    "git",
    [
      ...authorArgs,
      "commit",
      "-m",
      message,
      "-m",
      "Landed by Agent Pi after a green test run.",
      ...(scoped ? ["--only", "--", ...files] : []),
    ],
    root,
  );
  if (!commit.ok) {
    // Unstage before reporting. `git add` succeeded even though the commit
    // did not, which leaves the file staged-but-uncommitted - and a later
    // `git reset --hard` deletes exactly those files, because reset
    // restores the index to the target commit and anything staged that the
    // target does not contain is removed from the working tree.
    //
    // That is not hypothetical: it destroyed an agent's first-run identity,
    // soul, heart and goals. Only history.log survived, because nothing had
    // staged it. A failed commit must leave no trace to step on later.
    run("git", scoped ? ["reset", "-q", "HEAD", "--", ...files] : ["reset", "-q", "HEAD"], root);
    return { action: "refused", detail: `commit failed: ${commit.stderr}`, verdicts, verify: report };
  }

  if (canCommitDirectly) {
    markKnownGood(root);
    return {
      action: "committed",
      detail: `committed ${files.length} owned file(s) on ${currentBranch(root) ?? "HEAD"}`,
      verdicts,
      verify: report,
    };
  }

  const push = run("git", ["push", "-u", "origin", branch], root);
  if (!push.ok) {
    return {
      action: "pull_request",
      detail: `committed on ${branch} but push failed: ${push.stderr}`,
      verdicts,
      verify: report,
      branch,
    };
  }

  const blockedList = blocked.map((v) => `- \`${v.path}\` — ${v.reason}`).join("\n");
  const body = [
    message,
    "",
    "Opened by Agent Pi. The test suite passed before this was pushed:",
    `**${report.passed} passing, ${report.failed} failing.**`,
    "",
    blockedList ? `Needs review because:\n${blockedList}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const pr = run("gh", ["pr", "create", "--title", message, "--body", body], root);
  const prUrl = pr.ok ? pr.stdout.trim().split("\n").pop() : undefined;
  return {
    action: "pull_request",
    detail: pr.ok ? `opened a pull request for review` : `pushed ${branch}; gh pr create failed: ${pr.stderr}`,
    verdicts,
    verify: report,
    branch,
    prUrl,
  };
}

/**
 * Commit a single soul file on its own, without running the suite.
 *
 * The suite is the price of changing *code*, and rightly so. Soul files
 * are markdown — identity, heart, goals, lessons — and making the agent
 * run 91 tests before it can record that what it cares about has shifted
 * would mean it mostly would not bother. Then there is no diff to read,
 * which defeats the point of version-controlling its identity at all.
 *
 * Narrowly scoped on purpose: souls/ only, one path at a time, still
 * floor-checked, and never a code path. Anything else goes through
 * land() and takes the tests.
 */
export function commitSoulFile(
  root: string,
  relPath: string,
  message: string,
  options: { author?: { name: string; email: string } } = {},
): { ok: boolean; detail: string; sha?: string } {
  const verdict = classify(root, relPath, "own");
  if (verdict.zone !== "own") {
    return { ok: false, detail: `${verdict.path} is ${verdict.zone}: ${verdict.reason}` };
  }
  if (!/^souls\//.test(verdict.path)) {
    return { ok: false, detail: `${verdict.path} is not a soul file; use land() so the tests run` };
  }
  if (/\.(ts|tsx|js|mjs|cjs|json)$/.test(verdict.path)) {
    return { ok: false, detail: `${verdict.path} is code; use land() so the tests run` };
  }

  const added = run("git", ["add", "--", verdict.path], root);
  if (!added.ok) return { ok: false, detail: `git add failed: ${added.stderr}` };

  // Nothing staged means the content was identical; not an error.
  const staged = run("git", ["diff", "--cached", "--name-only", "--", verdict.path], root);
  if (staged.ok && staged.stdout.trim() === "") {
    return { ok: true, detail: "no change to record" };
  }

  const authorArgs =
    options.author && options.author.name && options.author.email
      ? ["-c", `user.name=${options.author.name}`, "-c", `user.email=${options.author.email}`]
      : [];
  const commit = run(
    "git",
    [...authorArgs, "commit", "-m", message, "--only", "--", verdict.path],
    root,
  );
  if (!commit.ok) {
    // Unstage before reporting. `git add` succeeded even though the commit
    // did not, which leaves the file staged-but-uncommitted - and a later
    // `git reset --hard` deletes exactly those files, because reset
    // restores the index to the target commit and anything staged that the
    // target does not contain is removed from the working tree.
    //
    // That is not hypothetical: it destroyed an agent's first-run identity,
    // soul, heart and goals. Only history.log survived, because nothing had
    // staged it. A failed commit must leave no trace to step on later.
    run("git", ["reset", "HEAD", "--", verdict.path], root);
    // By far the most common cause, and the stock git message buries it.
    // Without an identity every self-edit is written and then silently
    // not recorded, so the diffs the whole arrangement depends on never
    // appear.
    const why = /Please tell me who you are|empty ident|unable to auto-detect/i.test(commit.stderr)
      ? "git has no author identity in this checkout. Run:\n" +
        '  git config user.name "<name>"\n' +
        '  git config user.email "<email>"'
      : commit.stderr;
    return { ok: false, detail: `commit failed: ${why}` };
  }
  return { ok: true, detail: `recorded ${verdict.path}`, sha: head(root) ?? undefined };
}

/**
 * The agent's self-rewrite history, as diffs.
 *
 * Its soul files are version-controlled precisely so this is readable:
 * what it decided it was, and what it changed its mind about.
 */
export function soulHistory(root: string, soulName: string, limit = 10): string {
  const safe = /^[a-z0-9][a-z0-9_-]{0,38}$/i.test(soulName) ? soulName : "pi";
  const r = run(
    "git",
    ["log", `-${Math.max(1, Math.min(limit, 50))}`, "-p", "--format=%h %ad %s", "--date=short", "--", `souls/${safe}/`],
    root,
  );
  return r.ok ? r.stdout.trim() : `could not read history: ${r.stderr}`;
}
