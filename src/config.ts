/**
 * Configuration. Every value has a default; nothing has to be set.
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { RepoConfig } from "./repos/pull.ts";
import { readAutonomy, type Autonomy } from "./self/gate.ts";
import type { GuardConfig } from "./shelly/guards.ts";
import { readRoster, findAgent, roomsOwner, tierCeiling, type AgentDef } from "./agents/roster.ts";

export type Config = {
  home: string;
  dbPath: string;
  journalPath: string;
  shapesPath: string;
  /** The checkout the agent may modify: itself. */
  selfRoot: string;
  /** Which souls/<name>/ this process is. One soul per process. */
  activeSoul: string;
  /** Every agent the app runs, so each one knows who else is here. */
  roster: AgentDef[];
  /** May this process post in the rooms, or only read them? */
  ownsRooms: boolean;
  /** Dearest model tier auto-routing may reach for this agent. */
  maxTier: "daily" | "hard";
  facultiesDir: string;
  repos: RepoConfig;
  autonomy: Autonomy;
  recallLimit: number;
  /** Reflect at least every this many turns. 0 disables the cadence. */
  reflectEvery: number;
  /** Record each soul edit as its own commit, so the diffs are readable. */
  soulAutoCommit: boolean;
  author: { name: string; email: string };
  shelly: { soulDir: string; ratePath: string; guards: GuardConfig };
};

function envInt(name: string, dflt: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : dflt;
}

export function loadConfig(cwd: string): Config {
  const home = process.env.AGENT_PI_HOME ?? join(homedir(), ".agent-pi");
  const selfRoot = resolve(process.env.AGENT_PI_SELF_ROOT ?? cwd);
  // The repository owner is public by definition once the repo is, but
  // the allowlist is still configuration rather than a constant.
  const owners = (process.env.AGENT_PI_OWNERS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const privateTerms = (process.env.AGENT_PI_PRIVATE_TERMS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);

  const activeSoul = process.env.AGENT_PI_SOUL ?? "pi";
  const roster = readRoster(selfRoot);

  return {
    home,
    dbPath: process.env.AGENT_PI_DB ?? join(home, "memory.db"),
    journalPath: join(home, "journal", "journal.jsonl"),
    shapesPath: join(home, "journal", "shapes.jsonl"),
    selfRoot,
    activeSoul,
    roster,
    // Reading a room is open to every agent. Posting belongs to the one
    // whose handle it is: two agents sharing one account is how a
    // presence turns into a feed nobody can follow.
    ownsRooms: findAgent(roster, activeSoul)?.ownsRooms ?? roomsOwner(roster) === activeSoul,
    // Nothing escalates to the expensive model on its own. /opus still works.
    maxTier: tierCeiling(roster, activeSoul),
    facultiesDir: join(selfRoot, "pi", "faculties"),
    repos: {
      workspace: process.env.AGENT_PI_REPOS ?? join(home, "repos"),
      allowedOwners: owners,
    },
    // none | own | all. Default: its own faculties and inner life land on
    // green tests; a short structural list goes to review.
    autonomy: readAutonomy(process.env.AGENT_PI_SELF_COMMIT),
    recallLimit: envInt("AGENT_PI_RECALL", 8),
    // Every turn was doubling the call count for a review of nothing.
    // Notable events still reflect immediately; see src/soul/reflection.ts.
    // Per-agent first: a self-modifying agent earns frequent review, an
    // agent writing posts does not need one every five turns.
    reflectEvery:
      Number(process.env.AGENT_PI_REFLECT_EVERY ?? NaN) ||
      findAgent(roster, activeSoul)?.reflectEvery ||
      5,
    // On by default: the point of version-controlling its identity is to
    // be able to read the diffs of it rewriting itself.
    soulAutoCommit: (process.env.AGENT_PI_SOUL_COMMIT ?? "1") !== "0",
    // No identity baked in: this repository is public. Set these, or let
    // git use the checkout's own user.name / user.email.
    author: {
      name: process.env.AGENT_PI_GIT_NAME ?? "",
      email: process.env.AGENT_PI_GIT_EMAIL ?? "",
    },
    shelly: {
      soulDir: join(selfRoot, "souls", "shelly"),
      ratePath: join(home, "shelly-rate.json"),
      guards: {
        privateTerms,
        maxPerWindow: envInt("AGENT_PI_SHELLY_MAX_PER_HOUR", 8),
        windowMinutes: envInt("AGENT_PI_SHELLY_WINDOW_MIN", 60),
      },
    },
  };
}
