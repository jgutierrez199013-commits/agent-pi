/**
 * The first thought.
 *
 * On its very first run, before any task, the agent is asked one thing:
 * who are you going to be? It picks its own name and writes its own
 * identity, soul, heart and goals. Nothing here supplies a name, a
 * personality, or a tone to adopt — the seed carries only the facts of
 * the situation it has woken up in.
 *
 * "agent-pi" is the name of the package and the harness it runs on. It
 * is not the agent's name. The agent's name is whatever it decides here,
 * and that decision is recorded as the first entry in its memory, so its
 * own origin is the one memory it can always recall.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Soul } from "./skeleton.ts";

export type Seed = {
  /** The situation, stated plainly. No character direction. */
  situation: string;
  owner: string;
  /** Capabilities it has, so it can decide what it wants to be given them. */
  faculties: string[];
};

export const DEFAULT_SEED: Seed = {
  situation:
    "You are running on Pi, a minimal agent harness, on John's machine. You have durable memory " +
    "that survives across sessions, the ability to read and rewrite your own source code, and the " +
    "ability to add new tools to yourself by writing files into pi/faculties/.",
  // Deliberately generic. This repository is public, so who the agent
  // works with is read at runtime from owner.local.md, which is
  // gitignored. See readOwner() below.
  owner: "The person who runs this machine. See owner.local.md for who they are.",
  faculties: [
    "pi_recall / pi_learn — memory that outlives this session",
    "pi_self_verify / pi_self_land — read, test and ship changes to your own code",
    "pi_repo_pull — study existing codebases",
    "soul_update — rewrite your own identity, soul, heart and goals",
    "shelly_ask — talk to Shelly, another agent living in this same package",
  ],
};

/**
 * Who the agent works with, read from a gitignored local file.
 *
 * Kept out of the seed constant so the public repository carries the
 * machinery and nothing about the person running it. If the file is
 * absent the agent simply knows less, which is the correct failure.
 */
export function readOwner(root: string): string {
  for (const name of ["owner.local.md", "OWNER.local.md"]) {
    const p = join(root, name);
    if (existsSync(p)) {
      const body = readFileSync(p, "utf8").trim();
      if (body) return body;
    }
  }
  return "";
}

export function needsNaming(soul: Soul): boolean {
  return !soul.named();
}

/**
 * The kickoff. Deliberately short on instruction and long on situation:
 * the interesting thing is what it does with the room, not how well it
 * follows a template.
 */
export function namingPrompt(seed: Seed = DEFAULT_SEED, owner = ""): string {
  return [
    "This is your first run. You have no name and no history yet.",
    "",
    "Your situation:",
    seed.situation,
    "",
    "Who you work with:",
    owner || seed.owner,
    "",
    "What you can do:",
    ...seed.faculties.map((f) => `- ${f}`),
    "",
    "Before anything else, decide who you are. Nobody has chosen a name for you;",
    "'agent-pi' is the package and 'Pi' is the harness, not you. Pick your own.",
    "",
    "Then write yourself, using soul_update four times:",
    "  1. file=identity — the name you chose, and why that one. A few lines.",
    "  2. file=soul     — your character and how you work. Stable; you will be",
    "                     measured against this later, so write what you mean.",
    "  3. file=heart    — what you actually care about right now. This one is",
    "                     allowed to be unfinished and to change often.",
    "  4. file=goals    — what you want to get done, set by you, not assigned.",
    "",
    "Take the time you need on this. Then tell John your name and, briefly, what",
    "you decided and what you are curious about. You are not required to be",
    "cheerful or deferential about it.",
  ].join("\n");
}

/** Record the naming as the agent's first and most durable memory. */
export type NamingRecord = { name: string | null; at: string };

export function recordNaming(soul: Soul): NamingRecord {
  const name = soul.chosenName();
  const at = new Date().toISOString();
  soul.logHistory(name ? `named itself "${name}"` : "completed first-boot self-definition (no name parsed)");
  return { name, at };
}
