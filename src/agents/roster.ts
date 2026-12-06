/**
 * Typed view of the roster. The implementation is in roster.mjs because
 * the Electron main process imports it directly and a second copy would
 * drift; this file exists for the types and so TypeScript callers have
 * something to import.
 */
export type AgentDef = {
  /** souls/<soul>/ — also the mailbox identity and the memory scope. */
  soul: string;
  /** Tab label until the agent names itself; then its chosen name wins. */
  label: string;
  /** Degrees off the configured accent hue, so two tabs differ at a glance. */
  hueShift: number;
  /** May call room_act. Reading a room is open to every agent. */
  ownsRooms: boolean;
  /** Start with the app. An entry can be present but idle. */
  autostart: boolean;
  /** Dearest tier auto-routing may reach for this agent. */
  maxTier: "daily" | "hard";
  /** Turns between routine self-reviews; null uses the global setting. */
  reflectEvery: number | null;
};

export {
  ROSTER_FILE,
  DEFAULT_ROSTER,
  normalizeRoster,
  readRoster,
  findAgent,
  roomsOwner,
  tierCeiling,
} from "./roster.mjs";
