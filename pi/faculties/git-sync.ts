/**
 * git-sync — commit, pull and push without doing it by hand.
 *
 * Tools:
 *   git_status  read-only: branch, ahead/behind, what is changed
 *   git_sync    stage → commit → pull --rebase → push, with brakes
 *
 * Brakes (all refuse, none force):
 *   - never force-pushes, never rewrites published history
 *   - refuses to stage secret-looking or oversized files (a past `git add -A`
 *     once built a 190MB push that timed out)
 *   - if the rebase conflicts it aborts the rebase and reports, leaving the
 *     tree as it was
 *   - dryRun shows exactly what would happen and touches nothing
 *
 * Credentials are whatever git's own helper already has. This file never
 * reads, writes or prints one.
 */
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

export const MAX_BYTES = 5 * 1024 * 1024;
const SECRETISH = /(^|\/)(\.env(\..*)?|keys\.json|rooms\.json|id_rsa.*|.*\.pem|.*\.key|.*\.pfx)$|\.local(\.|$)/i;

export type Change = { code: string; path: string };

/** Pure: which changed paths must not be staged automatically? */
export function blocked(changes: Change[], sizeOf: (p: string) => number): { path: string; why: string }[] {
  const out: { path: string; why: string }[] = [];
  for (const c of changes) {
    if (c.code.includes("D")) continue; // deletions are fine
    if (SECRETISH.test(c.path)) out.push({ path: c.path, why: "looks like a secret or local-only file" });
    else if (sizeOf(c.path) > MAX_BYTES) out.push({ path: c.path, why: `larger than ${MAX_BYTES / 1024 / 1024}MB` });
  }
  return out;
}

/** Pure: parse `git status --porcelain` output. */
export function parsePorcelain(raw: string): Change[] {
  return raw
    .split("\n")
    .filter((l) => l.length > 3)
    .map((l) => {
      let path = l.slice(3);
      const arrow = path.indexOf(" -> ");
      if (arrow >= 0) path = path.slice(arrow + 4);
      return { code: l.slice(0, 2), path: path.replace(/^"|"$/g, "") };
    });
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function tryGit(root: string, ...args: string[]): { ok: boolean; out: string } {
  try {
    return { ok: true, out: git(root, ...args) };
  } catch (e: any) {
    return { ok: false, out: String(e.stderr || e.stdout || e.message).trim() };
  }
}

export function status(root: string): string {
  const branch = git(root, "rev-parse", "--abbrev-ref", "HEAD").trim();
  const ab = tryGit(root, "rev-list", "--left-right", "--count", "@{u}...HEAD");
  let track = "no upstream";
  if (ab.ok) {
    const [behind, ahead] = ab.out.trim().split(/\s+/);
    track = `${ahead} ahead, ${behind} behind upstream`;
  }
  const changes = parsePorcelain(git(root, "status", "--porcelain"));
  const lines = changes.slice(0, 30).map((c) => `  ${c.code} ${c.path}`);
  if (changes.length > 30) lines.push(`  …and ${changes.length - 30} more`);
  return [`branch ${branch}: ${track}`, changes.length ? `${changes.length} changed:` : "working tree clean", ...lines].join("\n");
}

export function sync(root: string, opts: { message?: string; push?: boolean; dryRun?: boolean }): string {
  const log: string[] = [];
  const changes = parsePorcelain(git(root, "status", "--porcelain"));
  const bad = blocked(changes, (p) => {
    try {
      return statSync(join(root, p)).size;
    } catch {
      return 0;
    }
  });
  if (bad.length) {
    return "REFUSED, nothing changed. Not staging:\n" + bad.map((b) => `  ${b.path}: ${b.why}`).join("\n") +
      "\nAdd to .gitignore or remove, then run again.";
  }
  const push = opts.push !== false;
  if (opts.dryRun) {
    return [
      changes.length ? `would commit ${changes.length} change(s):` : "nothing to commit",
      ...changes.slice(0, 30).map((c) => `  ${c.code} ${c.path}`),
      "would pull --rebase" + (push ? ", then push" : ""),
    ].join("\n");
  }
  if (changes.length) {
    git(root, "add", "-A");
    const msg = opts.message?.trim() || `sync: ${changes.length} file(s)`;
    const c = tryGit(root, "commit", "-m", msg);
    if (!c.ok) return `commit failed, nothing pushed:\n${c.out}`;
    log.push(`committed ${changes.length} file(s): ${msg}`);
  } else log.push("nothing to commit");

  const pull = tryGit(root, "pull", "--rebase");
  if (!pull.ok) {
    tryGit(root, "rebase", "--abort");
    return [...log, `pull --rebase failed; rebase aborted, tree left as it was. Nothing pushed:\n${pull.out}`].join("\n");
  }
  log.push("pulled (rebase) ok");
  if (!push) return [...log, "push skipped"].join("\n");

  const p = tryGit(root, "push");
  if (!p.ok) return [...log, `push failed:\n${p.out}`].join("\n");
  log.push("pushed");
  return log.join("\n");
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

export default function (pi: any, services: any) {
  const root = () => services?.config?.selfRoot ?? process.cwd();

  pi.registerTool({
    name: "git_status",
    label: "Git status",
    description: "Read-only: current branch, ahead/behind upstream, and changed files in the repo.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      try {
        return text(status(root()));
      } catch (e: any) {
        return text(`git_status failed: ${e.message}`);
      }
    },
  });

  pi.registerTool({
    name: "git_sync",
    label: "Git sync",
    description:
      "Stage, commit, pull --rebase and push the repo. Never force-pushes. Refuses secret-looking or >5MB files, " +
      "and aborts cleanly on a rebase conflict. Use dryRun first when unsure.",
    parameters: {
      type: "object",
      properties: {
        message: { type: "string", description: "Commit message (default: 'sync: N file(s)')" },
        push: { type: "boolean", description: "Push after pulling (default true)" },
        dryRun: { type: "boolean", description: "Show what would happen; change nothing" },
      },
      additionalProperties: false,
    },
    async execute(_id: string, params: { message?: string; push?: boolean; dryRun?: boolean }) {
      try {
        return text(sync(root(), params ?? {}));
      } catch (e: any) {
        return text(`git_sync failed: ${e.message}`);
      }
    },
  });
}
