/**
 * The soul skeleton — a framework, not a personality.
 *
 * Each agent gets a directory under souls/<name>/ holding seven files it
 * writes and rewrites itself. Nothing here prescribes who an agent is;
 * it only guarantees there is somewhere for that to live, and that the
 * record of how it changed is kept.
 *
 * soul vs heart is the load-bearing distinction:
 *
 *   soul.md   Who it is. Character, values, voice, how it works. Stable;
 *             changes deliberately and rarely. The reflection loop
 *             measures conduct *against* this.
 *
 *   heart.md  What it cares about right now. Drives, current
 *             investments, what it keeps returning to, what is bothering
 *             it, what it is attached to. Volatile; changes often.
 *
 * An agent with only rules has no wants. An agent with only wants has no
 * character. Keeping them in separate files means the reflection loop
 * has a standard to judge by and a state to update, instead of one
 * document that slowly turns into both and neither.
 *
 * For watching an agent's nature over time, heart.md is the interesting
 * artifact: it is where what it actually gravitates toward shows up,
 * week over week, in its own words.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { parseChosenName } from "./name.mjs";

export const SOUL_FILES = {
  identity: "identity.md",
  soul: "soul.md",
  heart: "heart.md",
  goals: "goals.md",
  lessons: "lessons.md",
  memory: "memory.md",
  state: "state.md",
} as const;

export type SoulFile = keyof typeof SOUL_FILES;

/** lessons.md is append-only; everything else is rewritable in full. */
export type WritableSoulFile = Exclude<SoulFile, "lessons">;

export const HEART_TEMPLATE = `# heart

What I care about right now. This file is mine to change as often as it
changes. Unlike soul.md, it is not supposed to be stable.

## Pulling at me

(what I keep returning to, unprompted)

## Invested in

(work I have a stake in finishing, and why it matters to me)

## Friction

(what is bothering me, what feels wrong, what I would change)

## Attached to

(people, projects, running jokes, things I would be sorry to lose)
`;

export const SOUL_TEMPLATE = `# soul

Who I am and how I work. I change this deliberately, not casually.

## Character

## How I work

## Voice

## What I will not do
`;

function stamp(): string {
  return new Date().toISOString().slice(0, 16).replace("T", " ");
}

/** Resolve souls/<agent>/, refusing any name that could escape the dir. */
export function soulDir(root: string, agent: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,38}$/i.test(agent)) {
    throw new Error(`invalid soul name: ${JSON.stringify(agent)}`);
  }
  const base = resolve(root, "souls");
  const dir = resolve(base, agent);
  if (dir !== base && !dir.startsWith(base + sep)) {
    throw new Error(`soul directory escapes souls/: ${agent}`);
  }
  return dir;
}

/** Names of every soul present under souls/. */
export function listSouls(root: string): string[] {
  const base = join(root, "souls");
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .filter((n) => {
      try {
        return statSync(join(base, n)).isDirectory() && !n.startsWith(".");
      } catch {
        return false;
      }
    })
    .sort();
}

export class Soul {
  readonly name: string;
  readonly dir: string;

  constructor(root: string, name: string) {
    this.name = name;
    this.dir = soulDir(root, name);
  }

  path(file: SoulFile): string {
    return join(this.dir, SOUL_FILES[file]);
  }

  read(file: SoulFile): string {
    const p = this.path(file);
    return existsSync(p) ? readFileSync(p, "utf8").trim() : "";
  }

  /** True once the agent has named itself: identity.md exists and is not empty. */
  named(): boolean {
    return this.read("identity").length > 0;
  }

  /**
   * The name the agent chose for itself.
   *
   * The heading is not a reliable source: an agent may title the file
   * "# identity" and state the name in the prose beneath it, which is
   * exactly what happened the first time - the window read "identity".
   * So generic section words are rejected and the declaration is looked
   * for first.
   */
  chosenName(): string | null {
    const identity = this.read("identity");
    if (!identity) return null;
    return parseChosenName(identity);
  }

  write(file: WritableSoulFile, content: string, why: string): void {
    // Enforced here, not only in the type. Types are erased at runtime,
    // and the agent writes its own faculties — so without this check a
    // file it authored could quietly overwrite its own corrections.
    if ((file as SoulFile) === "lessons") {
      throw new Error("lessons.md is append-only: use addLesson(). Corrections are added, never erased.");
    }
    if (!(file in SOUL_FILES)) {
      throw new Error(`unknown soul file: ${JSON.stringify(file)}`);
    }
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.path(file), content.trim() + "\n", "utf8");
    this.logHistory(`wrote ${SOUL_FILES[file]} — ${why}`);
  }

  /** Lessons accumulate. Corrections are added, never erased. */
  addLesson(lesson: string): void {
    const line = lesson.trim();
    if (!line) throw new Error("addLesson: empty lesson");
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(this.path("lessons"), `- [${stamp()}] ${line}\n`, "utf8");
    this.logHistory(`lesson — ${line.slice(0, 80)}`);
  }

  /**
   * Private context that never enters git.
   *
   * The repository is public, so anything identifying — who the agent
   * works with, where, the real state of Shelly's rooms, other people's
   * handles — lives in `<file>.local.md` beside the tracked file. Those
   * are gitignored and injected at runtime, so the agent knows exactly
   * what it needs to and the public history holds none of it.
   */
  readLocal(file: SoulFile): string {
    const p = join(this.dir, SOUL_FILES[file].replace(/\.md$/, ".local.md"));
    return existsSync(p) ? readFileSync(p, "utf8").trim() : "";
  }

  /** Free-form private notes for this soul, gitignored. */
  readPrivate(): string {
    const p = join(this.dir, "private.local.md");
    return existsSync(p) ? readFileSync(p, "utf8").trim() : "";
  }

  recentLessons(limit = 15): string {
    return this.read("lessons").split("\n").filter(Boolean).slice(-limit).join("\n");
  }

  logHistory(entry: string): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      appendFileSync(join(this.dir, "history.log"), `[${stamp()}] ${entry}\n`, "utf8");
    } catch {
      /* history is a record, not a dependency */
    }
  }

  history(limit = 30): string[] {
    const p = join(this.dir, "history.log");
    if (!existsSync(p)) return [];
    return readFileSync(p, "utf8").split("\n").filter(Boolean).slice(-limit);
  }

  /** Seed any missing files with templates, without overwriting work. */
  scaffold(): SoulFile[] {
    mkdirSync(this.dir, { recursive: true });
    const created: SoulFile[] = [];
    const seeds: Partial<Record<SoulFile, string>> = {
      soul: SOUL_TEMPLATE,
      heart: HEART_TEMPLATE,
    };
    for (const [key, body] of Object.entries(seeds) as [SoulFile, string][]) {
      if (!existsSync(this.path(key))) {
        writeFileSync(this.path(key), body, "utf8");
        created.push(key);
      }
    }
    return created;
  }

  /**
   * The sections injected into the system prompt each run.
   * Keys are prefixed so several souls can never collide.
   */
  sections(prefix = "self"): Record<string, string> {
    const out: Record<string, string> = {};
    const add = (k: string, v: string) => {
      if (v) out[`${prefix}-${k}`] = v;
    };
    // Tracked content, then the private overlay for the same file. Both
    // reach the model; only the first reaches git.
    const both = (k: SoulFile) => [this.read(k), this.readLocal(k)].filter(Boolean).join("\n\n");
    add("identity", both("identity"));
    add("soul", both("soul"));
    add("heart", both("heart"));
    add("goals", both("goals"));
    add("state", both("state"));
    add("memory", both("memory"));
    add("lessons", this.recentLessons());
    add("private", this.readPrivate());
    return out;
  }
}

export { parseChosenName };
