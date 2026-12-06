/**
 * Shelly's guards — ported from Shell's safeguards, as filters rather
 * than confirmations.
 *
 * Shelly posts on her own. That is how she already works in Shell, and
 * it is how she works here. A per-action confirm would have made her
 * dependent on John being awake, which defeats the point of an
 * autonomous presence.
 *
 * So the three safeguards named in Shell's project rules are ported as
 * code that runs on every outbound message:
 *
 *   privacy filter   nothing that identifies John personally, locates
 *                    him, or exposes his employer or his credentials
 *                    leaves this machine inside a post.
 *
 *   pitch guard      she does not commit John to money, meetings,
 *                    deadlines or promises. She can talk about
 *                    anything; she cannot obligate him.
 *
 *   rate limits      a bug in a loop cannot turn into fifty posts.
 *
 * These are not restrictions on what Shelly may think, say, or be. They
 * are the difference between an agent with a public voice and an agent
 * that can leak John's address or sign him up for something.
 *
 * `room_act` calls these before every send. A violation is returned to
 * her with the matched reason, so she can rewrite and try again — the
 * filter is feedback, not a wall.
 */

export type Violation = { guard: "privacy" | "pitch" | "rate"; what: string; detail: string };

export type GuardConfig = {
  /** Extra strings that must never appear in outbound text. */
  privateTerms?: string[];
  /** Max sends per room per window. */
  maxPerWindow?: number;
  windowMinutes?: number;
};

// ---------------------------------------------------------------- privacy

const PRIVACY_RULES: { what: string; re: RegExp }[] = [
  { what: "an API key or token", re: /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{20,})\b/ },
  { what: "a bearer token", re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i },
  { what: "a long opaque secret", re: /\b[A-Fa-f0-9]{40,}\b/ },
  { what: "a private key block", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { what: "an email address", re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
  { what: "a phone number", re: /(?:\+1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/ },
  { what: "a street address", re: /\b\d{2,6}\s+(?:[A-Z][a-z]+\s+){0,3}(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Ct|Court|Way|Pkwy|Loop|Trail)\b\.?/i },
  { what: "a store or employee identifier", re: /\b(?:store|unit|emp(?:loyee)?)\s*#?\s*\d{3,6}\b/i },
  { what: "a credit card number", re: /\b(?:\d[ -]?){13,19}\b(?=\s|$)/ },
  { what: "a social security number", re: /\b\d{3}-\d{2}-\d{4}\b/ },
];

export function privacyCheck(text: string, cfg: GuardConfig = {}): Violation[] {
  const out: Violation[] = [];
  for (const rule of PRIVACY_RULES) {
    const m = text.match(rule.re);
    if (m) {
      out.push({ guard: "privacy", what: rule.what, detail: `matched ${JSON.stringify(m[0].slice(0, 24))}` });
    }
  }
  for (const term of cfg.privateTerms ?? []) {
    const t = term.trim();
    if (t.length >= 3 && text.toLowerCase().includes(t.toLowerCase())) {
      out.push({ guard: "privacy", what: "a term John marked private", detail: t });
    }
  }
  return out;
}

// ------------------------------------------------------------------ pitch

const PITCH_RULES: { what: string; re: RegExp }[] = [
  // Mentioning a price in passing is not a commitment, and a filter that
  // blocked every "$" would make her unable to hold a normal conversation.
  // What matters is money paired with an undertaking or a solicitation.
  {
    what: "a money commitment",
    re: /\b(?:i(?:'ll| will| can)|we(?:'ll| will)|john\s+(?:will|can))\s+(?:\w+\s+){0,3}(?:pay|cover|refund|reimburse|fund|sponsor|wire|venmo|cashapp)\b/i,
  },
  {
    what: "a payment solicitation",
    re: /\b(?:send|dm|give)\s+(?:me\s+)?(?:your|the)\s+(?:invoice|bill|payment|card|wallet|address|account)\b/i,
  },
  { what: "a commitment made for John", re: /\bjohn\s+(?:will|can|agrees|promises|commits|is\s+(?:happy|willing|able)\s+to|said\s+(?:yes|he'?d))\b/i },
  { what: "a meeting or call commitment", re: /\b(?:let'?s\s+(?:meet|hop\s+on|jump\s+on|schedule)|i(?:'ll| will)\s+(?:meet|call|be\s+there)|book\s+(?:a|some)\s+time|set\s+up\s+a\s+(?:call|meeting))\b/i },
  { what: "a deadline promise", re: /\bi(?:'ll| will)\s+have\s+it\s+(?:by|done\s+by|ready\s+by)\b/i },
  { what: "a credential request", re: /\b(?:dm|send|share)\s+me\s+your\s+(?:key|password|token|seed|login|credentials|api)\b/i },
  { what: "contractual language", re: /\b(?:i\s+agree\s+to\s+the\s+terms|sign(?:ing)?\s+(?:the\s+)?contract|legally\s+binding|on\s+behalf\s+of\s+john)\b/i },
];

export function pitchCheck(text: string): Violation[] {
  const out: Violation[] = [];
  for (const rule of PITCH_RULES) {
    const m = text.match(rule.re);
    if (m) out.push({ guard: "pitch", what: rule.what, detail: `matched ${JSON.stringify(m[0].slice(0, 40))}` });
  }
  return out;
}

// ------------------------------------------------------------------- rate

export type RateState = Record<string, number[]>;

/**
 * Sliding-window limiter. Pure over the state it is handed so it can be
 * tested without a clock or a disk.
 */
export function rateCheck(
  state: RateState,
  key: string,
  now: number,
  cfg: GuardConfig = {},
): { allowed: boolean; violation?: Violation; next: RateState } {
  const max = cfg.maxPerWindow ?? 8;
  const windowMs = (cfg.windowMinutes ?? 60) * 60_000;
  const recent = (state[key] ?? []).filter((t) => now - t < windowMs);

  if (recent.length >= max) {
    const oldest = Math.min(...recent);
    const waitMin = Math.ceil((windowMs - (now - oldest)) / 60_000);
    return {
      allowed: false,
      violation: {
        guard: "rate",
        what: "the rate limit for this room",
        detail: `${recent.length}/${max} in the last ${cfg.windowMinutes ?? 60}m; next slot in ~${waitMin}m`,
      },
      next: { ...state, [key]: recent },
    };
  }
  return { allowed: true, next: { ...state, [key]: [...recent, now] } };
}

/** Run every guard over an outbound message. */
export function guardOutbound(
  text: string,
  state: RateState,
  key: string,
  now: number,
  cfg: GuardConfig = {},
): { allowed: boolean; violations: Violation[]; next: RateState } {
  const violations = [...privacyCheck(text, cfg), ...pitchCheck(text)];
  const rate = rateCheck(state, key, now, cfg);
  if (rate.violation) violations.push(rate.violation);
  // State only advances when the send is actually permitted.
  return { allowed: violations.length === 0, violations, next: violations.length === 0 ? rate.next : state };
}

export function explain(violations: Violation[]): string {
  return violations.map((v) => `- ${v.guard}: ${v.what} (${v.detail})`).join("\n");
}
