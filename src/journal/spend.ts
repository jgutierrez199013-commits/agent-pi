/**
 * Where the turns went.
 *
 * Tokens are spent per turn, and most of the turns in this package are
 * not the owner typing: a self-review, a mail wake, a naming prompt and a
 * retry are each a full turn nobody asked for directly. Those are the
 * ones worth being able to see, because they are the ones that can be
 * tuned down — and until this existed the only way to notice them was the
 * bill.
 *
 * Reads the journal, which is already being written. No new bookkeeping.
 */
import type { Entry } from "./log.ts";

/** One-off turns the agent starts that are neither a review nor mail. */
export const KICKOFFS = new Set(["first boot: naming prompt sent"]);

export type Spend = {
  since: string | null;
  /** Every turn the agent started itself: reviews + wakes + kickoffs. */
  turns: number;
  reflections: number;
  mailWakes: number;
  toolCalls: number;
  guardHolds: number;
  rollbacks: number;
  fetches: number;
  /** One-off self-started turns: the naming prompt and its like. */
  kickoffs: number;
  byKind: Record<string, number>;
};

export function summarize(entries: Entry[], sinceMs = 0): Spend {
  const kept = entries.filter((e) => {
    const t = Date.parse(e.at ?? "");
    return Number.isFinite(t) ? t >= sinceMs : true;
  });

  const byKind: Record<string, number> = {};
  let reflections = 0;
  let mailWakes = 0;
  let toolCalls = 0;
  let guardHolds = 0;
  let rollbacks = 0;
  let fetches = 0;
  let kickoffs = 0;

  for (const e of kept) {
    byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
    const what = e.what ?? "";
    if (/self-review/i.test(what)) reflections += 1;
    if (what === "woke for mail") mailWakes += 1;
    if (e.kind === "tool") toolCalls += 1;
    if (e.kind === "guard_held") guardHolds += 1;
    if (e.kind === "rolled_back") rollbacks += 1;
    if (/^reach_/.test(what)) fetches += 1;
    if (KICKOFFS.has(what)) kickoffs += 1;
  }

  const first = kept.find((e) => e.at)?.at ?? null;
  return {
    since: first,
    // Each of these is one whole turn, and none of them is the owner
    // asking for anything. Summed once — mail wakes used to land in this
    // total twice, which made the figure that exists to be trusted the
    // one figure that was wrong.
    turns: reflections + mailWakes + kickoffs,
    reflections,
    mailWakes,
    toolCalls,
    guardHolds,
    rollbacks,
    fetches,
    kickoffs,
    byKind,
  };
}

export function renderSpend(s: Spend, limits: { reflectEvery: number; maxTier: string }): string {
  const lines = [
    s.since ? `Since ${s.since.slice(0, 16).replace("T", " ")}:` : "Nothing recorded yet.",
    "",
    "Turns nobody asked for (each one costs a full turn):",
    `  self-reviews     ${s.reflections}   (every ${limits.reflectEvery} turns, plus anything notable)`,
    `  mail wakes       ${s.mailWakes}   (max 4/hour, 10 min apart)`,
    "",
    "Work:",
    `  tool calls       ${s.toolCalls}`,
    `  pages fetched    ${s.fetches}   (8k characters each, about 2k tokens)`,
    `  guards held      ${s.guardHolds}`,
    `  rollbacks        ${s.rollbacks}`,
    "",
    `Model ceiling: ${limits.maxTier}  (${limits.maxTier === "hard" ? "Opus on hard work" : "Sonnet unless /opus"})`,
  ];
  if (s.reflections > 0 && s.reflections >= s.toolCalls && s.toolCalls > 0) {
    lines.push(
      "",
      "More self-review than work done. Raise reflectEvery in agents.json, or say so and it can be raised.",
    );
  }
  return lines.join("\n");
}
