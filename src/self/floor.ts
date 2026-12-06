/**
 * The floor. This is the only permanent thing.
 *
 * Deliberately tiny and deliberately dull, so it can be read in full in
 * under a minute and audited by anyone — including the agent.
 *
 * It answers exactly one question: may this path be written at all, by
 * anybody, at any autonomy setting? Two cases say no:
 *
 *   1. it holds credentials
 *   2. it is outside the repository
 *
 * Everything else — which files the agent may land unattended, what
 * needs review, how zones are drawn — lives in gate.ts, which the agent
 * can rewrite once John turns autonomy up. This file stays put at every
 * setting.
 *
 * Why these two and nothing else: they are not about the agent's
 * character, its opinions, what it may say, or what it may become. They
 * protect John's accounts and John's machine from a single bad patch.
 * An agent that leaks a Vercel token or writes outside its own tree
 * stops being an experiment and becomes an incident, and the experiment
 * is the point.
 *
 * If this file should change, that is a conversation with a diff in it,
 * not a config value.
 */
import { resolve, relative, sep, posix } from "node:path";

/** Paths that never get written, whatever the autonomy setting. */
const CREDENTIALS: RegExp[] = [
  /(^|\/)\.env($|\.)/,
  /(^|\/)\.git\//,
  /(^|\/)id_(rsa|ed25519|dsa)/,
  /\.pem$/,
  /\.key$/,
  /\.p12$/,
  /(^|\/)credentials/i,
  /(^|\/)secrets?\.(json|ya?ml|txt|env)$/i,
  /(^|\/)keys\.json$/,
  /(^|\/)\.npmrc$/,
  /(^|\/)\.netrc$/,
  /(^|\/)\.aws\//,
  /(^|\/)\.ssh\//,
  /(^|\/)\.pi\/agent\/(settings|auth|credentials)/,
];

export type FloorVerdict = {
  allowed: boolean;
  /** Root-relative posix path when inside the repo, else the absolute path. */
  path: string;
  reason: string;
};

/**
 * May this path be written at all?
 * `root` is the repository root; anything resolving outside it is refused.
 */
export function floorCheck(root: string, candidate: string): FloorVerdict {
  const absRoot = resolve(root);
  const abs = resolve(absRoot, candidate);

  // Compare against root + separator, so a sibling sharing a name prefix
  // ("/repo-evil" against "/repo") is not mistaken for a child.
  if (abs !== absRoot && !abs.startsWith(absRoot + sep)) {
    return { allowed: false, path: abs, reason: "resolves outside the repository" };
  }

  const rel = relative(absRoot, abs).split(sep).join(posix.sep);
  if (rel === "") {
    return { allowed: false, path: abs, reason: "is the repository root itself" };
  }
  for (const re of CREDENTIALS) {
    if (re.test(rel)) {
      return { allowed: false, path: rel, reason: "holds credentials" };
    }
  }
  return { allowed: true, path: rel, reason: "is inside the repository and holds no credentials" };
}

/** The one file that stays protected at every autonomy setting: this one. */
export const FLOOR_FILE = "src/self/floor.ts";
