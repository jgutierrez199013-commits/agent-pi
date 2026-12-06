/**
 * soul-check — do my soul files on disk match what git last recorded?
 *
 * Why: on my first run soul_update said "Wrote" while the commits failed,
 * and later the working copy was reset. The disk and the record disagreed
 * and nothing told me. This runs when faculties load (session start) and
 * on demand, and says so loudly instead of leaving the record lying.
 *
 * Tool: soul_check  read-only. Reports missing/empty core files and any
 * soul file that is modified or untracked relative to HEAD.
 *
 * history.log is excluded (appended constantly); *.local.md never reaches
 * git by design. Nothing is written except one journal line on drift.
 */
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

export const CORE = ["identity.md", "soul.md", "heart.md", "goals.md"];

export type Problem = { path: string; why: string };

/** Pure: turn `git status --porcelain` lines for a soul dir into problems. */
export function drift(porcelain: string): Problem[] {
  const out: Problem[] = [];
  for (const l of porcelain.split("\n")) {
    if (l.length < 4) continue;
    const path = l.slice(3).replace(/^"|"$/g, "");
    if (/history\.log$/.test(path) || /\.local\.md$/.test(path)) continue;
    const code = l.slice(0, 2);
    out.push({ path, why: code === "??" ? "untracked (never committed)" : code.includes("D") ? "deleted from disk" : "differs from last commit" });
  }
  return out;
}

/** Pure-ish: core files missing or empty on disk. */
export function missing(dir: string, exists = existsSync, size = (p: string) => statSync(p).size): Problem[] {
  const out: Problem[] = [];
  for (const f of CORE) {
    const p = join(dir, f);
    if (!exists(p)) out.push({ path: p, why: "missing" });
    else if (size(p) === 0) out.push({ path: p, why: "empty" });
  }
  return out;
}

export function check(root: string, soul: string): Problem[] {
  const rel = `souls/${soul}`;
  let porcelain = "";
  try {
    porcelain = execFileSync("git", ["status", "--porcelain", "--", rel], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e: any) {
    return [{ path: rel, why: `git failed: ${String(e.stderr || e.message).trim()}` }];
  }
  return [...missing(join(root, rel)), ...drift(porcelain)];
}

export function report(problems: Problem[]): string {
  return problems.length ? problems.map((p) => `- ${p.path}: ${p.why}`).join("\n") : "Soul files match the last commit.";
}

export default function (pi: any, services: any) {
  const root = services?.config?.selfRoot ?? process.cwd();
  const soul = services?.config?.activeSoul ?? "pi";

  try {
    const problems = check(root, soul);
    if (problems.length) services?.journal?.write?.("session", "soul-check: drift", { soul, problems });
  } catch {
    /* never block startup */
  }

  pi.registerTool({
    name: "soul_check",
    label: "Soul check",
    description: "Compare my soul files on disk with the last git commit. Read-only.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      return { content: [{ type: "text", text: report(check(root, soul)) }], details: {} };
    },
  });
}
