/**
 * The gate — which of its own files the agent lands alone, and which it
 * proposes for review.
 *
 * This is policy, and it moves. The permanent part is floor.ts, which
 * only ever refuses credentials and paths outside the repository; this
 * file decides everything else and can itself be rewritten by the agent
 * once John sets autonomy to "all".
 *
 * Three autonomy settings, via AGENT_PI_SELF_COMMIT:
 *
 *   none   Nothing lands alone. Every change is a pull request.
 *   own    (default) Its own faculties and inner life land on green
 *          tests. A short list of structural files goes to review.
 *   all    Everything that passes the floor lands on green tests,
 *          including this file and the forge. Full self-authorship.
 *          floor.ts still needs John — and at this setting the agent
 *          can rewrite the rules that route its own changes, so the
 *          test suite becomes the only thing standing between a bad
 *          idea and main.
 *
 * What the agent owns outright at the default setting is most of itself:
 * its soul and heart, its goals, its lessons, its memory engine, its
 * research, its own new tools in pi/faculties/, its prompts, its skills,
 * its agent profiles, its docs, its tests, and the instructions file it
 * is handed at startup. It does not have to ask to change who it is or
 * to grow a new capability.
 */
import { floorCheck, FLOOR_FILE } from "./floor.ts";

export type Zone = "own" | "review" | "off";
export type Autonomy = "none" | "own" | "all";

export type Verdict = {
  zone: Zone;
  path: string;
  reason: string;
  /** Whether the agent may commit this unattended, given green tests. */
  mayCommit: boolean;
};

/**
 * Structural files held for review at the "own" setting.
 *
 * Kept short on purpose. Each one is here because editing it changes how
 * changes themselves are judged or how the agent speaks to other people
 * as John — not because the subject matter is sensitive.
 */
const REVIEW_PATTERNS: { re: RegExp; why: string }[] = [
  { re: /^src\/self\/gate\.ts$/, why: "routes every self-change, so it cannot quietly rewrite its own routing" },
  { re: /^src\/self\/forge\.ts$/, why: "runs the tests and the rollback that make unattended landing survivable" },
  {
    re: /^src\/shelly\/guards\.ts$/,
    why: "is the privacy filter and pitch guard on Shelly's public voice; she posts freely, but not from a stripped filter",
  },
  { re: /^pi\/index\.ts$/, why: "wires the floor into Pi's native write tools; add new faculties in pi/faculties/ instead" },
  {
    re: /^agents\.json$/,
    why: "is the roster: it decides how many agents run and which one may post in the rooms, so an agent editing it could grant itself a public voice",
  },
  {
    re: /^src\/agents\/roster\.(mjs|ts)$/,
    why: "is the roster in code, including who owns the rooms by default — the same promotion as agents.json, one layer down",
  },
  {
    re: /^src\/shelly\/delivery\.ts$/,
    why: "holds the brakes on an agent waking itself for mail; lifting them is how two agents talk to each other all night",
  },
  { re: /^package(-lock)?\.json$/, why: "adds dependencies, which run code on this machine" },
  { re: /^\.github\//, why: "is CI, which runs with repository credentials" },
  { re: /^CHARTER\.md$/, why: "states the constraints; amendments are worth reading as a diff" },
];

/** Everything here is the agent's own, at any setting above "none". */
const OWN_PATTERNS: RegExp[] = [
  /^souls\//, // identity, soul, heart, goals, lessons, memory, state
  /^pi\/faculties\//, // new tools and hooks it writes for itself
  /^src\//, // its own engine, minus the review list above
  /^test\//,
  /^docs\//,
  /^notes\//,
  /^prompts\//,
  /^skills\//,
  /^\.pi\/agents\//,
  /^AGENTS\.md$/,
  /^README\.md$/,
];

export function readAutonomy(raw: string | undefined): Autonomy {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "all") return "all";
  if (v === "none" || v === "0" || v === "false" || v === "no") return "none";
  return "own";
}

/**
 * Decide what the agent may do with a path.
 * `root` is the repository root.
 */
export function classify(root: string, candidate: string, autonomy: Autonomy = "own"): Verdict {
  const floor = floorCheck(root, candidate);
  if (!floor.allowed) {
    return { zone: "off", path: floor.path, reason: floor.reason, mayCommit: false };
  }
  const rel = floor.path;

  // The floor's own source is never landed unattended, at any setting.
  if (rel === FLOOR_FILE) {
    return {
      zone: "review",
      path: rel,
      reason: "is the floor itself, which stays reviewable at every autonomy setting",
      mayCommit: false,
    };
  }

  if (autonomy === "none") {
    return { zone: "review", path: rel, reason: "autonomy is set to none: everything is reviewed", mayCommit: false };
  }

  if (autonomy === "all") {
    return { zone: "own", path: rel, reason: "autonomy is set to all: anything above the floor lands on green tests", mayCommit: true };
  }

  for (const { re, why } of REVIEW_PATTERNS) {
    if (re.test(rel)) {
      return { zone: "review", path: rel, reason: why, mayCommit: false };
    }
  }
  for (const re of OWN_PATTERNS) {
    if (re.test(rel)) {
      return { zone: "own", path: rel, reason: "is the agent's own", mayCommit: true };
    }
  }
  return {
    zone: "review",
    path: rel,
    reason: "is unclassified, so it is reviewed rather than assumed safe",
    mayCommit: false,
  };
}

export function classifyAll(
  root: string,
  candidates: string[],
  autonomy: Autonomy = "own",
): { verdicts: Verdict[]; mayCommit: boolean; blocked: Verdict[] } {
  const verdicts = candidates.map((c) => classify(root, c, autonomy));
  const blocked = verdicts.filter((v) => !v.mayCommit);
  return { verdicts, mayCommit: blocked.length === 0 && verdicts.length > 0, blocked };
}
