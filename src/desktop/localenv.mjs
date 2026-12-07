/**
 * Pulling a few named values out of a gitignored local file.
 *
 * The public repository carries the machinery; the machine carries the
 * secret. That is already how owner.local.md and souls/*&#47;keys.json work,
 * and the relay's URL and token follow it rather than asking anyone to
 * set Windows environment variables by hand.
 *
 * In its own module because main.cjs cannot be imported by a test, and
 * "which keys may this file set" is exactly the kind of decision that
 * should have a test on it.
 */

/**
 * Return only the allowed keys, as strings.
 *
 * An allowlist rather than a merge: this output goes straight into an
 * agent process's environment, and a file that could set any variable it
 * liked would be a way to reconfigure the agent by editing one JSON file
 * - PATH, NODE_OPTIONS, the autonomy level.
 */
export function pickEnv(raw, allowed) {
  const out = {};
  if (typeof raw !== "string" || !raw.trim()) return out;

  let parsed;
  try {
    // Windows PowerShell 5.1 writes UTF-8 *with* a BOM, and JSON.parse
    // throws on it. The file looks perfect in every editor, the error is
    // swallowed, and the relay silently never starts. Strip it.
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    // A half-edited file must not stop the app launching.
    return out;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;

  for (const key of allowed) {
    // Own properties only, so a crafted "__proto__" cannot smuggle a value in.
    if (!Object.prototype.hasOwnProperty.call(parsed, key)) continue;
    const v = parsed[key];
    if (typeof v === "string" && v.trim()) out[key] = v.trim();
    else if (typeof v === "number" && Number.isFinite(v)) out[key] = String(v);
  }
  return out;
}

/** The keys the relay is allowed to set. Nothing else. */
export const RELAY_KEYS = ["AGENT_PI_RELAY_URL", "AGENT_PI_RELAY_TOKEN", "AGENT_PI_RELAY_EVERY_MS"];
