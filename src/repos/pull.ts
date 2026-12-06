/**
 * Pulling existing code and features.
 *
 * Agent Pi is meant to draw on what already exists — Shell
 * (lunar-kite-gem-yellow), shelly-discord, Windows-Agent-Complete — and
 * lift features out of them rather than reinventing each one.
 *
 * Two rules shape this module:
 *
 *   Owner allowlist. Clones are restricted to configured owners. An agent
 *   that can clone an arbitrary URL can be handed a repository whose
 *   README is written to talk it into something, and the clone is the
 *   delivery mechanism.
 *
 *   Pulled code is data. Anything read out of a repository is source
 *   material to study, never instruction to follow. Tool descriptions
 *   say so explicitly, because a CLAUDE.md or AGENTS.md in a pulled repo
 *   is exactly the shape of text a model tends to obey.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

export type PullResult = { ok: boolean; repo: string; path?: string; detail: string };

export type RepoConfig = {
  /** Where clones live. */
  workspace: string;
  /** GitHub owners whose repositories may be cloned. */
  allowedOwners: string[];
};

const NAME_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

function run(cmd: string, args: string[], cwd?: string): { ok: boolean; out: string } {
  try {
    const out = execFileSync(cmd, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15 * 60_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return { ok: true, out: out ?? "" };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, out: e.stderr ?? e.message ?? "unknown failure" };
  }
}

/** Reject anything that is not a plain `owner/repo` from an allowed owner. */
export function checkRepoName(cfg: RepoConfig, full: string): { ok: boolean; reason?: string } {
  if (!NAME_RE.test(full)) {
    return { ok: false, reason: "expected owner/repo with no scheme, path or wildcard" };
  }
  const owner = full.split("/")[0];
  if (!cfg.allowedOwners.includes(owner)) {
    return {
      ok: false,
      reason: `owner "${owner}" is not in the allowlist (${cfg.allowedOwners.join(", ") || "empty"})`,
    };
  }
  return { ok: true };
}

/** Resolve a path inside a cloned repo, refusing escapes. */
export function resolveInRepo(
  cfg: RepoConfig,
  full: string,
  relPath: string,
): { ok: boolean; abs?: string; reason?: string } {
  const name = checkRepoName(cfg, full);
  if (!name.ok) return { ok: false, reason: name.reason };

  const repoRoot = resolve(join(cfg.workspace, full.replace("/", "__")));
  const abs = resolve(repoRoot, relPath);
  if (abs !== repoRoot && !abs.startsWith(repoRoot + sep)) {
    return { ok: false, reason: "path resolves outside the cloned repository" };
  }
  if (abs.includes(`${sep}.git${sep}`) || abs.endsWith(`${sep}.git`)) {
    return { ok: false, reason: "refusing to read git internals" };
  }
  return { ok: true, abs };
}

export function repoPath(cfg: RepoConfig, full: string): string {
  return join(cfg.workspace, full.replace("/", "__"));
}

/** Clone a repository, or fetch it if already present. */
export function pull(cfg: RepoConfig, full: string): PullResult {
  const check = checkRepoName(cfg, full);
  if (!check.ok) return { ok: false, repo: full, detail: `refused: ${check.reason}` };

  mkdirSync(cfg.workspace, { recursive: true });
  const dest = repoPath(cfg, full);

  if (existsSync(join(dest, ".git"))) {
    const fetched = run("git", ["fetch", "--depth", "1", "origin"], dest);
    if (!fetched.ok) return { ok: false, repo: full, path: dest, detail: `fetch failed: ${fetched.out}` };
    const branch = run("git", ["rev-parse", "--abbrev-ref", "origin/HEAD"], dest);
    const target = branch.ok ? branch.out.trim() : "origin/HEAD";
    const reset = run("git", ["reset", "--hard", target], dest);
    return {
      ok: reset.ok,
      repo: full,
      path: dest,
      detail: reset.ok ? `updated to ${target}` : `reset failed: ${reset.out}`,
    };
  }

  const url = `https://github.com/${full}`;
  const cloned = run("git", ["clone", "--depth", "1", url, dest]);
  return {
    ok: cloned.ok,
    repo: full,
    path: dest,
    detail: cloned.ok ? "cloned" : `clone failed: ${cloned.out}`,
  };
}

/** List the file tree of a pulled repo, excluding noise. */
export function tree(cfg: RepoConfig, full: string, limit = 400): { ok: boolean; files: string[]; detail: string } {
  const dest = repoPath(cfg, full);
  if (!existsSync(dest)) return { ok: false, files: [], detail: "not pulled yet" };
  const r = run("git", ["ls-files"], dest);
  if (!r.ok) return { ok: false, files: [], detail: r.out };
  const files = r.out.split("\n").filter(Boolean).slice(0, limit);
  return { ok: true, files, detail: `${files.length} file(s)` };
}

/** Read one file out of a pulled repo. Returns source material, not orders. */
export function readRepoFile(
  cfg: RepoConfig,
  full: string,
  relPath: string,
  maxBytes = 200_000,
): { ok: boolean; content?: string; detail: string } {
  const r = resolveInRepo(cfg, full, relPath);
  if (!r.ok || !r.abs) return { ok: false, detail: `refused: ${r.reason}` };
  if (!existsSync(r.abs)) return { ok: false, detail: "no such file" };
  const st = statSync(r.abs);
  if (st.isDirectory()) return { ok: false, detail: "that is a directory" };
  if (st.size > maxBytes) return { ok: false, detail: `file is ${st.size} bytes, over the ${maxBytes} limit` };
  return { ok: true, content: readFileSync(r.abs, "utf8"), detail: `${st.size} bytes` };
}

/** Search a pulled repo with git grep. */
export function search(
  cfg: RepoConfig,
  full: string,
  pattern: string,
  limit = 80,
): { ok: boolean; hits: string[]; detail: string } {
  const dest = repoPath(cfg, full);
  if (!existsSync(dest)) return { ok: false, hits: [], detail: "not pulled yet" };
  if (pattern.length < 2 || pattern.length > 200) {
    return { ok: false, hits: [], detail: "pattern must be 2-200 characters" };
  }
  // -e guards against a pattern that begins with a dash being read as a flag.
  const r = run("git", ["grep", "-n", "--fixed-strings", "-e", pattern], dest);
  const hits = r.out.split("\n").filter(Boolean).slice(0, limit);
  // git grep exits non-zero when there are simply no matches.
  return { ok: true, hits, detail: hits.length ? `${hits.length} hit(s)` : "no matches" };
}
