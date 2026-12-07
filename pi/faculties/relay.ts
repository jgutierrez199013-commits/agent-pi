/**
 * relay - reach the agents from a phone.
 *
 * Polls the web app for messages the owner sent from any device, stages
 * any attachments into drop/, injects the text, and sends replies back.
 * The reasoning and the brakes live in src/relay/protocol.ts; this is the
 * wiring.
 *
 * Off unless AGENT_PI_RELAY_URL and AGENT_PI_RELAY_TOKEN are set, so a
 * checkout with no relay configured behaves exactly as before.
 */
import { createWriteStream, mkdirSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import {
  parseInbox, wakeText, clampBody, localName, freshPoll, backoffMs, shouldPoll,
  type Inbound, type PollState,
} from "../../src/relay/protocol.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

/** A phone video is the realistic ceiling; anything larger is a mistake. */
const MAX_FILE_BYTES = 250 * 1024 * 1024;

export default function (pi: any, services: any) {
  const base = (process.env.AGENT_PI_RELAY_URL ?? "").replace(/\/+$/, "");
  const token = process.env.AGENT_PI_RELAY_TOKEN ?? "";
  if (!base || !token) return;

  const soul = (): string => services?.config?.activeSoul ?? "pi";
  const root = (): string => services?.config?.selfRoot ?? process.cwd();
  const every = Math.max(3_000, Number(process.env.AGENT_PI_RELAY_EVERY_MS ?? 8_000) || 8_000);

  let state: PollState = freshPoll();
  let busy = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const note = (what: string, detail?: unknown): void => {
    try {
      services?.journal?.write?.("tool", what, detail);
    } catch {
      /* bookkeeping never breaks a turn */
    }
  };

  /** One authenticated call. Never throws; never logs the token. */
  const call = async (path: string, init?: RequestInit): Promise<unknown | null> => {
    try {
      const res = await fetch(`${base}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(init?.headers ?? {}),
        },
        redirect: "manual", // never carry the token to another host
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        state.failures += 1;
        if (res.status === 401 || res.status === 403) note("relay rejected", { status: res.status });
        return null;
      }
      state.failures = 0;
      return await res.json();
    } catch {
      state.failures += 1;
      return null;
    }
  };

  /**
   * Tell the web app whether this agent is working, so the orb on the
   * phone matches reality.
   *
   * This doubles as the health check, because the inbox endpoint *leases*
   * messages - calling it to see whether the relay is alive would hand
   * queued messages to nobody and mark them delivered.
   */
  const announce = async (working: boolean): Promise<unknown | null> =>
    call("/api/agent/state", {
      method: "POST",
      body: JSON.stringify({ agent: soul(), working }),
    });

  /**
   * Fetch one attachment into drop/, streamed so a video never sits in
   * memory. Returns the local filename, or null if anything went wrong -
   * and a null must never be reported to the agent as a staged file.
   */
  const stage = async (att: Inbound["attachments"][number]): Promise<string | null> => {
    if (att.bytes > MAX_FILE_BYTES) {
      note("relay file too large", { bytes: att.bytes });
      return null;
    }
    const signed = (await call(`/api/agent/file?key=${encodeURIComponent(att.key)}`)) as { url?: string } | null;
    if (!signed?.url) return null;

    const name = localName(att);
    const dir = join(root(), "drop");
    try {
      mkdirSync(dir, { recursive: true });
      // The signed URL is single-purpose and carries no credential of
      // ours, so this request deliberately sends no Authorization header.
      const res = await fetch(signed.url, { signal: AbortSignal.timeout(300_000) });
      if (!res.ok || !res.body) return null;
      await pipeline(Readable.fromWeb(res.body as any), createWriteStream(join(dir, name)));
      return name;
    } catch {
      note("relay file failed", { name });
      return null;
    }
  };

  const poll = async (): Promise<void> => {
    if (!shouldPoll(state, Date.now(), busy)) return;

    const payload = await call(`/api/agent/inbox?agent=${encodeURIComponent(soul())}`);
    if (payload === null) {
      state.quietUntil = Date.now() + backoffMs(state.failures, every);
      return;
    }

    const messages: Inbound[] = parseInbox(payload, soul());
    if (!messages.length) return;

    // Stage files before waking the agent, so the wake text can only
    // claim a file is in drop/ when it actually is.
    const staged = new Map<number, string[]>();
    for (const m of messages) {
      const names: string[] = [];
      for (const att of m.attachments) {
        const name = await stage(att);
        if (name) names.push(name);
      }
      if (names.length) staged.set(m.id, names);
    }

    state.lastId = Math.max(state.lastId, ...messages.map((m) => m.id));
    note("relay received", { count: messages.length, lastId: state.lastId, files: staged.size });
    pi.sendUserMessage(wakeText(messages, staged));
  };

  pi.registerTool({
    name: "relay_say",
    label: "Reply to the owner's phone",
    description:
      "Send a message back to your owner on whatever device they are using. Use this whenever you are " +
      "answering something that arrived through the relay - a reply written only into this window " +
      "never reaches them, because they are not at this machine. Also fine for telling them something " +
      "unprompted that is worth interrupting them for; they get it on their phone, so weigh that.",
    parameters: {
      type: "object",
      properties: {
        body: { type: "string", description: "What to send them" },
        replyTo: { type: "number", description: "The [#id] of the message you are answering, if any" },
      },
      required: ["body"],
    },
    async execute(_id: string, params: { body: string; replyTo?: number }) {
      const body = clampBody(String(params.body ?? ""));
      if (!body.trim()) return text("Nothing to send.");
      const ok = await call("/api/agent/reply", {
        method: "POST",
        body: JSON.stringify({ agent: soul(), body, replyTo: params.replyTo ?? null }),
      });
      note("relay sent", { ok: ok !== null, chars: body.length });
      return text(
        ok === null
          ? "Could not reach the relay, so they have NOT seen that. It is not queued - say it again when the relay is back, or leave it in your journal."
          : "Sent to their phone.",
      );
    },
  });

  pi.registerCommand("relay", {
    description: "Relay status: where it points and whether it is answering",
    handler: async (_args: string, ctx: any) => {
      // Deliberately the state endpoint and not the inbox: the inbox
      // would consume whatever is waiting.
      const health = await announce(busy);
      ctx.ui.notify(
        [
          `relay:    ${base}`,
          `agent:    ${soul()}`,
          `polling:  every ${Math.round(every / 1000)}s`,
          `state:    ${health === null ? `not answering (${state.failures} failures in a row)` : "answering"}`,
          `last id:  ${state.lastId}`,
          `files:    staged into ${join(root(), "drop")}`,
        ].join("\n"),
        health === null ? "warning" : "info",
      );
    },
  });

  pi.on("before_agent_start", async () => {
    busy = true;
    void announce(true);
  });
  pi.on("agent_settled", async () => {
    busy = false;
    void announce(false);
  });

  /**
   * Start the poll loop.
   *
   * Faculties are loaded from *inside* pi/index.ts's session_start handler,
   * so by the time this file runs that event has already fired and is
   * mid-dispatch. A pi.on("session_start") here would register a handler
   * for an event that will not come again this session, and the loop would
   * never start - which is exactly what happened the first time: the tool
   * and the command registered fine and nothing ever polled.
   *
   * The timer is parked on globalThis so that reloading the faculty with
   * /faculties replaces the old loop instead of leaving a second one
   * running alongside it.
   */
  const slot = globalThis as unknown as { __relayTimer?: ReturnType<typeof setInterval> };

  const start = (): void => {
    if (slot.__relayTimer) clearInterval(slot.__relayTimer);
    timer = setInterval(() => {
      void poll();
    }, every);
    timer.unref?.();
    slot.__relayTimer = timer;
    void announce(false);
    note("relay started", { base, every });
  };

  const stop = (): void => {
    if (slot.__relayTimer) clearInterval(slot.__relayTimer);
    slot.__relayTimer = undefined;
    timer = null;
  };

  // Now, not on an event.
  start();

  // Kept for a session that genuinely starts later than this file loads.
  pi.on("session_start", async () => {
    if (!timer) start();
  });

  pi.on("session_shutdown", async () => {
    stop();
  });
}
