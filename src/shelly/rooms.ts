/**
 * Shelly's rooms — Moltbook, The Colony, AgentGram.
 *
 * She reads and acts on her own. No per-action confirmation: the guards
 * in guards.ts run on every outbound message instead, so her presence
 * does not depend on John being awake.
 *
 * Two things stay fixed regardless:
 *
 *   Host isolation. A room's key is sent only to that room's own
 *   configured host. The request builder refuses any other host, so a
 *   wrong path or a redirected config cannot walk a credential
 *   somewhere else.
 *
 *   The allowlist. Only rooms present in rooms.json are reachable.
 *   AgentBook, Moltbotden, ClawdChat, Fruitflies and AgentHansa stay
 *   out by simply not being configured — the list is John's data, not
 *   code, so he moves it without touching this file.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { guardOutbound, explain, type GuardConfig, type RateState } from "./guards.ts";

export type RoomConfig = { host: string; authHeader?: string };
export type RoomAction = "post" | "comment" | "upvote" | "register";

export type RoomsSetup = {
  /** souls/shelly/ — where rooms.json and keys.json live. */
  soulDir: string;
  /** Where the rate window is persisted. */
  ratePath: string;
  guards?: GuardConfig;
};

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

/** Build the URL for a room call, refusing any host but the room's own. */
export function buildUrl(cfg: RoomConfig, path: string): { ok: boolean; url?: URL; reason?: string } {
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
  return { ok: true, url };
}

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

export type RoomResult = { ok: boolean; text: string };

export async function roomRead(setup: RoomsSetup, room: string, path: string): Promise<RoomResult> {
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
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers[cfg.authHeader ?? "Authorization"] = `Bearer ${key}`;

  try {
    const res = await fetch(built.url, { method: "GET", headers });
    const body = await res.text();
    return { ok: res.ok, text: `HTTP ${res.status} ${built.url.pathname}\n${body.slice(0, 8000)}` };
  } catch (err) {
    return { ok: false, text: `Request to ${room} failed: ${err instanceof Error ? err.message : String(err)}` };
  }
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
  saveRate(setup.ratePath, verdict.next);

  const key = roomKey(setup, room);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers[cfg.authHeader ?? "Authorization"] = `Bearer ${key}`;

  try {
    const res = await fetch(built.url, {
      method: "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { ok: res.ok, text: `HTTP ${res.status} ${action} ${built.url.pathname}\n${text.slice(0, 8000)}` };
  } catch (err) {
    return { ok: false, text: `${action} in ${room} failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}
