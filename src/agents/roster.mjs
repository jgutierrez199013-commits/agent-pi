/**
 * The roster: which agents this package runs, and what each is allowed
 * to do.
 *
 * Plain JavaScript for the same reason as src/soul/name.mjs — both sides
 * need it and a duplicate drifts. The Pi extension imports it through
 * roster.ts for the types; the Electron main process imports this file
 * directly, because it is the one deciding how many processes to spawn.
 *
 * Before this existed there was a single `activeSoul` and one spawn, so a
 * second agent could only ever be a persona swap: put Shelly in and the
 * other one was gone. Each entry here gets its own process, soul
 * directory, mailbox identity and tab.
 *
 * `agents.json` at the repository root overrides the default. It is a
 * normal tracked file, so adding a third agent is a file edit rather than
 * a rebuild — and an agent with enough autonomy can edit its own roster.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const ROSTER_FILE = "agents.json";

/**
 * `pi` is the directory the first agent was scaffolded into before it had
 * a name. Renaming it would orphan its memory rows and its git history,
 * so the directory keeps the old name and the agent goes by what it chose.
 */
export const DEFAULT_ROSTER = [
  // Keel reaches Opus on its own, because it rewrites its own source and a
  // bad self-edit costs more than the tokens. Shelly is capped at Sonnet:
  // her work is reading rooms and writing in a voice, and the auto-router
  // would otherwise send her to Opus every time a post happened to contain
  // a filename or run long. She can still ask for Opus with /opus.
  { soul: "pi", label: "Agent", hueShift: 0, ownsRooms: false, autostart: true, maxTier: "hard", reflectEvery: 5 },
  { soul: "shelly", label: "Shelly", hueShift: -38, ownsRooms: true, autostart: true, maxTier: "daily", reflectEvery: 8 },
];

const TIERS = ["daily", "hard"];

const SOUL_OK = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** A turn count, or null to fall back to the global setting. */
function positiveInt(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

function clampHue(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-180, Math.min(180, Math.round(n)));
}

const fresh = () => DEFAULT_ROSTER.map((d) => ({ ...d }));

/**
 * Repair rather than reject. A broken roster that dropped every agent
 * would make the app launch empty, and the only thing worse than a bad
 * default is no agent at all.
 */
export function normalizeRoster(raw) {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray(raw.agents)
      ? raw.agents
      : null;
  if (!list) return fresh();

  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const soul = typeof item.soul === "string" ? item.soul.trim().toLowerCase() : "";
    // The soul name becomes a path segment under souls/. Anything that
    // could climb out of it is dropped, not sanitized into something
    // adjacent that happens to resolve.
    if (!SOUL_OK.test(soul) || seen.has(soul)) continue;
    seen.add(soul);
    out.push({
      soul,
      label:
        typeof item.label === "string" && item.label.trim()
          ? item.label.trim().slice(0, 32)
          : soul,
      hueShift: clampHue(item.hueShift),
      // The two are deliberately asymmetric, and both directions fail
      // safe: granting a privilege needs exactly `true`, while declining
      // to start needs only something falsy. `autostart: 0` meant "on"
      // until a test asked what 0 was supposed to mean.
      ownsRooms: item.ownsRooms === true,
      autostart: item.autostart === undefined ? true : Boolean(item.autostart),
      // The ceiling auto-routing may reach. An unknown value caps at the
      // cheaper tier rather than the dearer one: a typo should not quietly
      // put an agent on the expensive model for a week.
      maxTier: TIERS.includes(String(item.maxTier)) ? String(item.maxTier) : "daily",
      reflectEvery: positiveInt(item.reflectEvery),
    });
  }
  return out.length ? out : fresh();
}

export function readRoster(root) {
  const path = join(root, ROSTER_FILE);
  if (!existsSync(path)) return fresh();
  try {
    return normalizeRoster(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    // Malformed JSON is usually an agent's own edit mid-flight. It should
    // see the default rather than an empty window while it works out why.
    return fresh();
  }
}

export function findAgent(roster, soul) {
  return roster.find((a) => a.soul === soul) ?? null;
}

/**
 * Who may post. Exactly one agent owns the rooms: the keys are one
 * account, and two agents posting under the same handle is how a presence
 * turns into a feed nobody can follow.
 */
export function roomsOwner(roster) {
  return roster.find((a) => a.ownsRooms)?.soul ?? null;
}

/**
 * The dearest model tier auto-routing may pick for this agent. Manual
 * /opus still works — the point is that nothing escalates silently.
 */
export function tierCeiling(roster, soul) {
  return findAgent(roster, soul)?.maxTier ?? "daily";
}
