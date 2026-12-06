/**
 * Shape adapters for Pi lifecycle event payloads.
 *
 * Pi's published extension docs name the lifecycle events but do not
 * define the payload shape of `context`, `message_end` or
 * `session_compact`. Rather than guess a shape and ship code that
 * silently captures nothing, this module:
 *
 *   1. tries the plausible shapes in order, and
 *   2. records the actual top-level keys it was handed, once per event
 *      type, to the journal.
 *
 * That log is readable by Pi itself, so the first thing this agent can
 * usefully do to improve its own code is replace these heuristics with
 * the exact adapter for the Pi version it is running on. The self-write
 * loop's first real task is written into its own foundations.
 */

export type Harvested = { role: string; text: string; tool?: string };

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const p = part as Record<string, unknown>;
          if (typeof p.text === "string") return p.text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/** Pull any message-like text out of an unknown event payload. */
export function harvestMessages(event: unknown): Harvested[] {
  if (!event || typeof event !== "object") return [];
  const e = event as Record<string, unknown>;
  const out: Harvested[] = [];

  const pushMessage = (m: unknown): void => {
    if (!m || typeof m !== "object") return;
    const msg = m as Record<string, unknown>;
    const role = typeof msg.role === "string" ? msg.role : "unknown";
    const text =
      textFromContent(msg.content) ||
      (typeof msg.text === "string" ? msg.text : "");
    const tool = typeof msg.toolName === "string" ? msg.toolName : undefined;
    if (text.trim()) out.push({ role, text: text.trim(), tool });
  };

  if (Array.isArray(e.messages)) for (const m of e.messages) pushMessage(m);
  if (e.message) pushMessage(e.message);
  if (out.length === 0) {
    const direct = textFromContent(e.content) || (typeof e.text === "string" ? e.text : "");
    if (direct.trim()) out.push({ role: typeof e.role === "string" ? e.role : "unknown", text: direct.trim() });
  }
  return out;
}

/** Describe a payload's structure without recording its contents. */
export function describeShape(event: unknown): Record<string, string> {
  if (!event || typeof event !== "object") return { __type: typeof event };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(event as Record<string, unknown>)) {
    out[k] = Array.isArray(v) ? `array[${v.length}]` : v === null ? "null" : typeof v;
  }
  return out;
}
