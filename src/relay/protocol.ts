/**
 * The phone-to-agent relay: the pure half.
 *
 * Both agents run on the owner's machine, behind a home network, on a box
 * that sleeps. A phone cannot reach them directly, so messages go through
 * a queue: the web app writes them, the machine polls for them, and
 * replies go back the same way. Nothing is exposed inbound, and anything
 * sent while the machine is off simply waits.
 *
 * The machine never holds the database credential. It talks to the web
 * app's own API with a bearer token, which keeps Postgres reachable from
 * exactly one place and keeps this faculty dependency-free - plain fetch,
 * nothing to install.
 *
 * ## What authorises a message
 *
 * On the web app's side a sender holds a session that was established by
 * a one-time link and lives as a row in Postgres, so a lost device is
 * revoked by one UPDATE. That is the gate, and it is not this faculty's
 * gate to keep: everything arriving here has already passed it.
 *
 * What this side is responsible for is the opposite direction. A message
 * that arrives over the internet is treated as the owner speaking,
 * because that is what the relay is for - so the floor still refuses
 * credentials and anything outside the repository, and Shelly's guards
 * still hold her posts. Those limits do not relax because the request
 * came through here rather than through the window on the machine.
 */

export type Agent = string;

/** An attachment as the web app describes it. The bytes are fetched separately. */
export type Attachment = {
  key: string;
  name: string;
  type: string;
  bytes: number;
};

export type Inbound = {
  id: number;
  agent: Agent;
  body: string;
  attachments: Attachment[];
  at: string;
};

export type Outbound = {
  agent: Agent;
  body: string;
  replyTo?: number;
};

/** The per-poll shape the web app returns. */
export type InboxResponse = { messages?: unknown };

/** Only keys this relay could have minted. */
const KEY = /^drop\/[A-Za-z0-9._-]+$/;

/**
 * A filename safe to create inside drop/.
 *
 * The name travelled from a phone, so it is attacker-shaped by default:
 * it may contain separators, a drive letter, dots that climb out of the
 * folder, or nothing usable at all. The object key is already validated
 * and unique, so it is the thing to fall back to.
 */
export function localName(att: Attachment): string {
  const fromKey = att.key.slice("drop/".length);
  const base = att.name.replace(/^.*[\\/]/, "").trim();
  const clean = base.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/^\.+/, "").slice(0, 80);
  if (!clean || clean === "_") return fromKey;
  // Keep the key's uniqueness in front so two photos named IMG_0001.jpg
  // do not land on top of each other.
  const stamp = fromKey.slice(0, 24).replace(/[^A-Za-z0-9-]/g, "");
  return `${stamp}-${clean}`;
}

/**
 * Validate what came back over the wire. The web app is ours, but this
 * runs inside an agent with filesystem access, and a malformed or hostile
 * payload should produce no messages rather than a crash or a half-built
 * object.
 */
export function parseInbox(payload: unknown, agent: Agent): Inbound[] {
  const raw = (payload as InboxResponse)?.messages;
  if (!Array.isArray(raw)) return [];
  const out: Inbound[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    // Postgres bigint arrives as a string over JSON.
    const id = Number(m.id);
    const body = typeof m.body === "string" ? m.body : "";
    if (!Number.isFinite(id) || id <= 0) continue;

    const attachments: Attachment[] = [];
    if (Array.isArray(m.files)) {
      for (const f of m.files) {
        if (!f || typeof f !== "object") continue;
        const a = f as Record<string, unknown>;
        const key = typeof a.key === "string" ? a.key : "";
        if (!KEY.test(key)) continue;
        attachments.push({
          key,
          name: typeof a.name === "string" ? a.name : "",
          type: typeof a.type === "string" ? a.type : "application/octet-stream",
          bytes: Number.isFinite(Number(a.bytes)) ? Number(a.bytes) : 0,
        });
      }
    }

    // A body may legitimately be empty when the message is only files.
    if (!body.trim() && attachments.length === 0) continue;

    // A message addressed to the other agent must never be delivered
    // here, whatever the server said. Absent, trust the agent we asked for.
    const to = typeof m.agent === "string" ? m.agent.toLowerCase() : agent.toLowerCase();
    if (to !== agent.toLowerCase()) continue;

    const at =
      typeof m.created_at === "string" ? m.created_at : typeof m.at === "string" ? m.at : new Date().toISOString();

    out.push({ id, agent: to, body, attachments, at });
  }
  return out.sort((a, b) => a.id - b.id);
}

export const MAX_BODY = 16_000;

/** Trim an outbound reply and say so, rather than having the API reject it. */
export function clampBody(body: string, max = MAX_BODY): string {
  if (body.length <= max) return body;
  return `${body.slice(0, max - 60)}\n\n[cut: ${body.length - max + 60} more characters]`;
}

/**
 * The text injected to wake the agent.
 *
 * Unlike the agent-to-agent mailbox, this IS the owner, so it is not
 * framed as reported speech. What it does say is where the message came
 * from, because a message that arrived over the internet deserves a
 * different kind of attention than one typed into the window on the
 * machine itself.
 */
export function wakeText(messages: Inbound[], staged: Map<number, string[]> = new Map()): string {
  const head =
    messages.length === 1
      ? "A message from your owner, sent from one of their devices:"
      : `${messages.length} messages from your owner, sent from their devices:`;

  const body = messages
    .map((m) => {
      const names = staged.get(m.id) ?? [];
      const files = names.length
        ? `\n   (attached, already in drop/: ${names.join(", ")} - read them with drop_read)`
        : m.attachments.length
          ? `\n   (${m.attachments.length} attachment(s) could not be downloaded - say so rather than guessing at them)`
          : "";
      return `  [#${m.id}] ${m.body || "(no text, see the attachment)"}${files}`;
    })
    .join("\n");

  return [
    head,
    "",
    body,
    "",
    "Reply with relay_say so it reaches their phone; a reply only in this window will not.",
    "They are not at this machine, so anything needing their hands has to wait, and anything",
    "you are unsure about is worth asking rather than assuming.",
  ].join("\n");
}

export type PollState = { lastId: number; failures: number; quietUntil: number };

export function freshPoll(): PollState {
  return { lastId: 0, failures: 0, quietUntil: 0 };
}

/**
 * Back off on repeated failure. A phone relay that retries every three
 * seconds through an outage is a good way to find a rate limit, and the
 * machine may simply be offline.
 */
export function backoffMs(failures: number, baseMs: number): number {
  if (failures <= 0) return baseMs;
  return Math.min(baseMs * 2 ** Math.min(failures, 6), 5 * 60_000);
}

export function shouldPoll(state: PollState, now: number, busy: boolean): boolean {
  if (busy) return false;
  return now >= state.quietUntil;
}
