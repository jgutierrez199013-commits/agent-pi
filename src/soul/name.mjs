/**
 * Reading the name an agent chose for itself.
 *
 * Plain JavaScript so both sides use the same code: the Pi extension
 * imports it from TypeScript, and the Electron main process imports it
 * directly. It was duplicated once and immediately drifted - the window
 * showed "identity" while the agent was called Keel, because the copy in
 * the desktop app took the first markdown heading and the file was
 * titled "# identity" with the name in the prose below.
 */

/** Words that name a section, never an agent. */
const GENERIC = new Set([
  "identity", "soul", "heart", "goals", "lessons", "memory", "state",
  "me", "about", "self", "who i am", "name", "readme", "overview", "profile",
]);

const clean = (v) => v.trim().replace(/[*_`.,:;]+$/g, "").replace(/[*_`]/g, "").trim();
const usable = (v) => v.length > 0 && v.length <= 60 && !GENERIC.has(v.toLowerCase());

/**
 * @param {string} identity contents of identity.md
 * @returns {string|null}
 */
export function parseChosenName(identity) {
  if (!identity) return null;

  // 1. An explicit field wins.
  const field = identity.match(/^[-*]?\s*(?:\*\*)?Name(?:\*\*)?\s*:\s*(.+)$/im);
  if (field) {
    const v = clean(field[1]);
    if (usable(v)) return v;
  }

  // 2. A first-person declaration, which is how an agent usually says it.
  const declared =
    identity.match(/\bI am\s+\*\*([^*\n]{1,60})\*\*/i) ??
    identity.match(/\bMy name is\s+\*\*?([^*\n.]{1,60})\*\*?/i) ??
    identity.match(/\bI am\s+([A-Z][\w'-]{1,40})\b/);
  if (declared) {
    const v = clean(declared[1]);
    if (usable(v)) return v;
  }

  // 3. A heading, only if it is not a section word.
  for (const m of identity.matchAll(/^#+\s+(.+)$/gm)) {
    const v = clean(m[1]);
    if (usable(v)) return v;
  }

  return null;
}
