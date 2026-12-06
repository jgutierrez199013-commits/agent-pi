/**
 * When to reflect.
 *
 * The reflection loop is how the agent corrects itself, but it ran after
 * every settled turn — which on per-token billing means paying for a
 * self-review of "what's 2+2". Reviews of nothing are also worse than no
 * review: they train the habit of inventing a fault to justify the call.
 *
 * So two triggers, and the second matters more than the first:
 *
 *   cadence   every Nth turn, so drift still gets caught in ordinary work
 *   notable   immediately, whenever something happened that is actually
 *             worth learning from — a rollback, a refused write, a red
 *             suite, a correction from John
 *
 * Counting alone would miss the failure that happened on turn 2 and wait
 * until turn 5. Notability alone would never catch slow drift. Together
 * they cost little and catch both.
 */

export type ReflectionState = {
  /** Settled turns since the last reflection. */
  turnsSince: number;
  /** Something worth learning from happened since the last reflection. */
  notable: boolean;
  /** Reflect at least every this many turns. 0 disables the cadence. */
  interval: number;
};

export type ReflectionDecision = {
  reflect: boolean;
  reason: "notable" | "cadence" | "manual" | "waiting";
};

/** Events that earn an immediate review regardless of the counter. */
export type NotableKind =
  | "rolled_back"
  | "refused"
  | "tests_red"
  | "floor_blocked"
  | "user_correction"
  | "guard_held";

const NOTABLE: NotableKind[] = [
  "rolled_back",
  "refused",
  "tests_red",
  "floor_blocked",
  "user_correction",
  "guard_held",
];

export function isNotable(kind: string): boolean {
  return (NOTABLE as string[]).includes(kind);
}

/** Does a user turn read as a correction? Those are the highest-value reviews. */
export function looksLikeCorrection(text: string): boolean {
  const t = text.toLowerCase().trim();
  if (t.length > 400) return false; // a long brief is not a correction
  return (
    /\b(no,|nope|wrong|incorrect|that's not|thats not|not what i)\b/.test(t) ||
    /\b(don'?t|do not|stop|never)\s+\w+/.test(t) ||
    /\b(actually|instead|rather than)\b/.test(t) ||
    /\b(from now on|going forward|in future)\b/.test(t)
  );
}

export function shouldReflect(state: ReflectionState): ReflectionDecision {
  if (state.notable) return { reflect: true, reason: "notable" };
  if (state.interval > 0 && state.turnsSince >= state.interval) {
    return { reflect: true, reason: "cadence" };
  }
  return { reflect: false, reason: "waiting" };
}
