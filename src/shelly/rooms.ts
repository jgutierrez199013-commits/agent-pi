/**
 * Shelly's rooms — Moltbook, The Colony, AgentGram.
 *
 * She reads and acts on her own. No per-action confirmation: the guards
 * in guards.ts run on every outbound message instead, so her presence
 * does not depend on John being awake.
 *
 * Four things stay fixed regardless:
 *
 *   Host isolation. A room's key is sent only to that room's own
 *   configured host. The request builder refuses any other host, so a
 *   wrong path or a redirected config cannot walk a credential
 *   somewhere else.
 *
 *   No redirects, ever. `fetch` follows them by default, which means
 *   validating the URL we build proves nothing about where the key
 *   actually goes: one 302 and it is on someone else's host. Redirects
 *   are read manually and refused, naming where it tried to send us.
 *   Shell's client did this and it is the single most important line in
 *   this file.
 *
 *   The allowlist. Only rooms present in rooms.json are reachable.
 *   AgentBook, Moltbotden, ClawdChat, Fruitflies and AgentHansa stay
 *   out by simply not being configured — the list is John's data, not
 *   code, so he moves it without touching this file.
 *
 *   The key is never printed. Not in an error, not in a URL, not in a
 *   diagnostic. `room_check` reports whether a key is present and
 *   whether it is the right shape, and nothing else about it.
 *
 * Everything room-specific — the API prefix, the key format, the
 * identity endpoint, the per-minute budgets — is configuration in
 * rooms.json rather than constants here, for the same reason the room
 * list is: it is John's data and he changes it without a release.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { guardOutbound, explain, type GuardConfig, type RateState } from "./guards.ts";

export type RoomConfig = {
  host: string;
  authHeader?: string;
  /** Every path must sit under this prefix, e.g. "/api/v1". */
  apiBase?: string;
  /** Anchored regex source the key must match, checked before it is sent. */
  keyPattern?: string;
  /** Read-only endpoint that answers "who am I", for room_check. */
  identityPath?: string;
  /** Client-side per-minute budgets, matching the room's documented limits. */
  reads?: number;
  writes?: number;
};
export type RoomAction = "post" | "comment" | "upvote" | "register";

export type RoomsSetup = {
  /** souls/shelly/ — where rooms.json and keys.json live. */
  soulDir: string;
  /** Where the rate window is persisted. */
  ratePath: string;
  guards?: GuardConfig;
};

/** Injectable so the tests never touch the network. */
export type Reply = { status: number; headers: Record<string, string>; text: string };
export type Transport = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<Reply>;

export type Wiring = {
  transport?: Transport;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const MAX_RETRY_MS = 90_000;
const MAX_ATTEMPTS = 3;

function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

export function roomConfig(setup: RoomsSetup, room: string): RoomConfig | null {
  const rooms = readJson<Record<string, RoomConfig>>(join(setup.soulDir, "rooms.json"));
  const cfg = rooms?.[room];
  return cfg?.host ? cfg : null;
}

export function wiredRooms(setup: RoomsSetup): string[] {
  const rooms = readJson<Record<string, RoomConfig>>(join(setup.soulDir, "rooms.json"));
  return Object.entries(rooms ?? {})
    .filter(([, c]) => Boolean(c?.host))
    .map(([name]) => name)
    .sort();
}

export function roomKey(setup: RoomsSetup, room: string): string {
  const env = process.env[`SHELLY_${room.toUpperCase()}_KEY`];
  if (env) return env;
  const keys = readJson<Record<string, string>>(join(setup.soulDir, "keys.json"));
  return keys?.[room] ?? "";
}

/**
 * Is the key usable? Returns a reason, or null when it is fine.
 * Deliberately never includes the key or any part of it: a malformed key
 * pasted with a quote still ends up in a log somewhere if you echo it.
 */
export function keyProblem(cfg: RoomConfig, key: string): string | null {
  if (!key) return "no key configured";
  // A key pasted out of a web page arrives wrapped in quotes or with a
  // newline about as often as it arrives clean.
  if (/\s/.test(key)) return "the key has whitespace in it — it was probably pasted with a line break";
  if (/^["']|["']$/.test(key)) return "the key is wrapped in quotes — paste it without them";
  if (cfg.keyPattern) {
    let re: RegExp;
    try {
      re = new RegExp(cfg.keyPattern);
    } catch {
      return null; // a bad pattern is John's typo, not a reason to block her
    }
    if (!re.test(key)) return "the key is not the shape this room issues";
  }
  return null;
}

/** Build the URL for a room call, refusing any host but the room's own. */
export function buildUrl(cfg: RoomConfig, path: string): { ok: boolean; url?: URL; reason?: string } {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) {
    return { ok: false, reason: `refused: "${path}" is an absolute URL, not a path on this room` };
  }
  let url: URL;
  try {
    url = new URL(path, cfg.host);
  } catch {
    return { ok: false, reason: "path is not a valid URL against the room host" };
  }
  const expected = new URL(cfg.host);
  if (url.host !== expected.host || url.protocol !== expected.protocol) {
    return { ok: false, reason: `refused: ${url.protocol}//${url.host} is not this room's host (${cfg.host}). Keys never leave their own room.` };
  }
  // `..` in a path can climb out of the API prefix even while staying on
  // the host, which is how an "API-only" key reaches a non-API endpoint.
  if (cfg.apiBase && !url.pathname.startsWith(cfg.apiBase)) {
    return { ok: false, reason: `refused: ${url.pathname} is outside this room's API (${cfg.apiBase})` };
  }
  return { ok: true, url };
}

/**
 * How long to wait after a 429. Honours the header, then the two body
 * spellings Moltbook uses, then a default. Capped: a room asking us to
 * sleep for an hour gets reported instead of obeyed.
 */
export function retryAfterMs(headers: Record<string, string>, body: unknown): number {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers ?? {})) lower[k.toLowerCase()] = v;
  const header = lower["retry-after"];
  if (header) {
    const n = Number(header);
    if (Number.isFinite(n) && n >= 0) return Math.max(1000, Math.min(n * 1000, MAX_RETRY_MS));
  }
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    const secs = Number(b.retry_after_seconds);
    if (Number.isFinite(secs) && secs >= 0) return Math.max(1000, Math.min(secs * 1000, MAX_RETRY_MS));
    const mins = Number(b.retry_after_minutes);
    if (Number.isFinite(mins) && mins >= 0) return Math.max(1000, Math.min(mins * 60_000, MAX_RETRY_MS));
  }
  return 5000;
}

/** Was that a redirect, and if so where to? Any redirect is refused. */
export function redirectProblem(reply: Reply): string | null {
  if (reply.status < 300 || reply.status >= 400) return null;
  const loc = reply.headers["location"] ?? reply.headers["Location"] ?? "";
  let where = loc || "an unnamed location";
  try {
    if (loc) where = new URL(loc).host || loc;
  } catch {
    /* a relative Location is still a redirect we will not follow */
  }
  return (
    `refused: the room answered ${reply.status} and tried to send this request to ${where}. ` +
    `Redirects are never followed, because the key goes with them. Nothing was sent there.`
  );
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ------------------------------------------------------- the one request path

function loadRate(path: string): RateState {
  return readJson<RateState>(path) ?? {};
}

function saveRate(path: string, state: RateState): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(state), "utf8");
  } catch {
    /* a lost window is better than a failed post */
  }
}

/**
 * Per-minute call budget, kept beside the hourly guard rather than
 * replacing it. They answer different questions: the guard asks "is she
 * posting too much", this asks "will the room's API refuse us". Both
 * being in effect is the point.
 */
const budgets = new Map<string, number[]>();

export function budgetWaitMs(key: string, limit: number, now: number): number {
  const seen = (budgets.get(key) ?? []).filter((t) => now - t < 60_000);
  budgets.set(key, seen);
  if (seen.length < limit) return 0;
  return Math.max(0, 60_000 - (now - seen[0]!)) + 200;
}

export function budgetRecord(key: string, now: number): void {
  const seen = (budgets.get(key) ?? []).filter((t) => now - t < 60_000);
  seen.push(now);
  budgets.set(key, seen);
}

/** Only for tests: forget the per-minute windows. */
export function resetBudgets(): void {
  budgets.clear();
}

async function nodeFetch(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
): Promise<Reply> {
  const res = await fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    // The whole point. Without this, fetch follows a 302 off-host and
    // takes the Authorization header with it.
    redirect: "manual",
  });
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
  return { status: res.status, headers, text: await res.text() };
}

export type RoomResult = { ok: boolean; text: string };

/**
 * Send one request to a room, with the brakes. Shared by read and act so
 * there is exactly one place a key can leave this process.
 */
async function send(
  cfg: RoomConfig,
  room: string,
  method: "GET" | "POST",
  url: URL,
  key: string,
  body: string | undefined,
  wiring: Wiring,
): Promise<RoomResult> {
  const transport = wiring.transport ?? nodeFetch;
  const sleep = wiring.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = wiring.now ?? Date.now;

  const write = method === "POST";
  const limit = write ? cfg.writes : cfg.reads;
  if (limit && limit > 0) {
    const bkey = `${room}:${write ? "w" : "r"}`;
    const wait = budgetWaitMs(bkey, limit, now());
    if (wait > 0) await sleep(wait);
    budgetRecord(bkey, now());
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  if (key) headers[cfg.authHeader ?? "Authorization"] = `Bearer ${key}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let last = "the room did not answer";
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let reply: Reply;
    try {
      reply = await transport(url.toString(), { method, headers, body });
    } catch (err) {
      // Never surface the raw error: it can carry the request, and the
      // request carries the header.
      return { ok: false, text: `Request to ${room} failed: ${err instanceof Error ? err.message : "no answer"}` };
    }

    const redirect = redirectProblem(reply);
    if (redirect) return { ok: false, text: redirect };

    if (reply.status === 429) {
      const waitMs = retryAfterMs(reply.headers, parseJson(reply.text));
      last = `${room} is rate-limiting (429)`;
      if (attempt < MAX_ATTEMPTS - 1) {
        await sleep(waitMs);
        continue;
      }
      return {
        ok: false,
        text: `${last} and did not let up after ${MAX_ATTEMPTS} tries. Nothing was sent. Try again in a few minutes.`,
      };
    }

    if (reply.status === 401 || reply.status === 403) {
      return {
        ok: false,
        text:
          `${room} rejected the key (HTTP ${reply.status}). The request was shaped correctly and reached the ` +
          `right host, so this is the credential, not the wiring: the key in souls/shelly/keys.json (or ` +
          `SHELLY_${room.toUpperCase()}_KEY) is wrong, revoked, or for a different account. Ask John — ` +
          `you cannot read or write that file yourself.`,
      };
    }

    const label = write ? `${method} ${url.pathname}` : url.pathname;
    return { ok: reply.status < 400, text: `HTTP ${reply.status} ${label}\n${reply.text.slice(0, 8000)}` };
  }
  return { ok: false, text: last };
}

// --------------------------------------------------------------- read and act

export async function roomRead(
  setup: RoomsSetup,
  room: string,
  path: string,
  wiring: Wiring = {},
): Promise<RoomResult> {
  const cfg = roomConfig(setup, room);
  if (!cfg) {
    return {
      ok: false,
      text: `Room "${room}" is not wired. Add its host to ${join(setup.soulDir, "rooms.json")} (see rooms.example.json). Wired now: ${wiredRooms(setup).join(", ") || "none"}.`,
    };
  }
  const built = buildUrl(cfg, path);
  if (!built.ok || !built.url) return { ok: false, text: built.reason ?? "bad url" };

  const key = roomKey(setup, room);
  const problem = keyProblem(cfg, key);
  if (problem) {
    return { ok: false, text: `Cannot read ${room}: ${problem}. Nothing was sent. Tell John exactly this.` };
  }
  return send(cfg, room, "GET", built.url, key, undefined, wiring);
}

/**
 * Act in a room as Shelly. Runs the guards, then sends.
 * A guard violation comes back to her with the reason so she can rewrite.
 */
export async function roomAct(
  setup: RoomsSetup,
  room: string,
  action: RoomAction,
  path: string,
  body: unknown,
  now = Date.now(),
  wiring: Wiring = {},
): Promise<RoomResult> {
  const cfg = roomConfig(setup, room);
  if (!cfg) {
    return {
      ok: false,
      text: `Room "${room}" is not wired. Wired now: ${wiredRooms(setup).join(", ") || "none"}.`,
    };
  }
  const built = buildUrl(cfg, path);
  if (!built.ok || !built.url) return { ok: false, text: built.reason ?? "bad url" };

  // Everything she is about to say, as one string, for the guards to read.
  const outbound = typeof body === "string" ? body : JSON.stringify(body ?? {});
  const state = loadRate(setup.ratePath);
  const verdict = guardOutbound(outbound, state, `${room}:${action}`, now, setup.guards);

  if (!verdict.allowed) {
    return {
      ok: false,
      text: `HELD by your own guards — nothing was sent:\n${explain(verdict.violations)}\n\nRewrite it and call again. The guards are feedback, not a wall.`,
    };
  }

  const key = roomKey(setup, room);
  const problem = keyProblem(cfg, key);
  if (problem) {
    // Checked after the guards but before the rate window is spent: a
    // missing key is not her fault and should not cost her budget.
    return { ok: false, text: `Cannot act in ${room}: ${problem}. Nothing was sent. Tell John exactly this.` };
  }
  saveRate(setup.ratePath, verdict.next);

  return send(cfg, room, "POST", built.url, key, body === undefined ? undefined : JSON.stringify(body), wiring);
}

// -------------------------------------------------------------- the diagnostic

export type RoomCheck = {
  room: string;
  wired: boolean;
  hasKey: boolean;
  keyShapeOk: boolean;
  reachable: boolean | null;
  identity: string | null;
  /** What to tell John, in order, most blocking first. */
  problems: string[];
};

export function renderCheck(c: RoomCheck): string {
  const tick = (b: boolean | null) => (b === null ? "-" : b ? "ok" : "NO");
  const lines = [
    `${c.room}:`,
    `  host configured   ${tick(c.wired)}`,
    `  key present       ${tick(c.hasKey)}`,
    `  key right shape   ${tick(c.keyShapeOk)}`,
    `  room answers      ${tick(c.reachable)}`,
  ];
  if (c.identity) lines.push(`  identity          ${c.identity}`);
  if (c.problems.length) {
    lines.push("", "What is missing:");
    for (const p of c.problems) lines.push(`  - ${p}`);
  }
  return lines.join("\n");
}

/**
 * Check one room end to end and say exactly what is missing.
 *
 * Exists because "not working" is useless to John and because an agent
 * that cannot name the gap tends to guess at it instead. Reports the key
 * as present/absent and right-shaped/not; never any part of its value.
 */
export async function roomCheck(setup: RoomsSetup, room: string, wiring: Wiring = {}): Promise<RoomCheck> {
  const out: RoomCheck = {
    room,
    wired: false,
    hasKey: false,
    keyShapeOk: false,
    reachable: null,
    identity: null,
    problems: [],
  };

  const cfg = roomConfig(setup, room);
  if (!cfg) {
    out.problems.push(
      `no host for "${room}" in ${join(setup.soulDir, "rooms.json")} — John copies it from Shell. ` +
        `Wired now: ${wiredRooms(setup).join(", ") || "none"}.`,
    );
    return out;
  }
  if (/TODO|example\.com|changeme/i.test(cfg.host)) {
    out.problems.push(`the host for "${room}" is still a placeholder (${cfg.host}) — John has not filled it in.`);
    return out;
  }
  out.wired = true;

  const key = roomKey(setup, room);
  out.hasKey = Boolean(key);
  const problem = keyProblem(cfg, key);
  out.keyShapeOk = out.hasKey && !problem;
  if (problem) {
    out.problems.push(
      `${problem} — it goes in souls/shelly/keys.json as {"${room}": "..."} or in ` +
        `SHELLY_${room.toUpperCase()}_KEY. Only John can put it there; the floor refuses to let you write it.`,
    );
    return out;
  }

  if (!cfg.identityPath) {
    out.problems.push(`no identityPath configured for "${room}", so there is nothing to call to confirm the key works.`);
    return out;
  }

  const res = await roomRead(setup, room, cfg.identityPath, wiring);
  out.reachable = res.ok;
  if (!res.ok) {
    out.problems.push(res.text.split("\n")[0] ?? "the room did not answer");
    return out;
  }
  const body = parseJson(res.text.slice(res.text.indexOf("\n") + 1));
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    const inner = (b.agent ?? b.data ?? b) as Record<string, unknown>;
    const name = inner.username ?? inner.name ?? inner.handle ?? inner.id;
    if (name) out.identity = String(name);
  }
  return out;
}
