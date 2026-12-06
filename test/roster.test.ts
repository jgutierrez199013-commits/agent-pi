import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  normalizeRoster,
  readRoster,
  findAgent,
  roomsOwner,
  DEFAULT_ROSTER,
  ROSTER_FILE,
  tierCeiling,
} from "../src/agents/roster.ts";

function root(): string {
  return mkdtempSync(join(tmpdir(), "roster-"));
}

function write(dir: string, body: string): void {
  writeFileSync(join(dir, ROSTER_FILE), body, "utf8");
}

// ------------------------------------------------------------------ defaults

test("the default roster runs both agents and gives the rooms to Shelly", () => {
  assert.deepEqual(DEFAULT_ROSTER.map((a) => a.soul), ["pi", "shelly"]);
  assert.equal(roomsOwner(DEFAULT_ROSTER), "shelly");
  // The whole point of the roster: two entries, so neither replaces the other.
  assert.ok(DEFAULT_ROSTER.every((a) => a.autostart));
});

test("a missing agents.json falls back to the default rather than no agents", () => {
  const r = readRoster(root());
  assert.deepEqual(r.map((a) => a.soul), ["pi", "shelly"]);
});

test("the default is a copy, so a caller cannot mutate it for everyone", () => {
  const a = readRoster(root());
  a[0]!.label = "clobbered";
  assert.equal(readRoster(root())[0]!.label, "Agent");
  assert.equal(DEFAULT_ROSTER[0]!.label, "Agent");
});

// ------------------------------------------------------------------- reading

test("agents.json is read, in either the bare-array or wrapped shape", () => {
  const a = root();
  write(a, JSON.stringify([{ soul: "one" }, { soul: "two", ownsRooms: true }]));
  assert.deepEqual(readRoster(a).map((x) => x.soul), ["one", "two"]);
  assert.equal(roomsOwner(readRoster(a)), "two");

  const b = root();
  write(b, JSON.stringify({ agents: [{ soul: "solo" }] }));
  assert.deepEqual(readRoster(b).map((x) => x.soul), ["solo"]);
});

test("the shipped agents.json parses to exactly the default roster", () => {
  // It is a tracked file an agent may edit; if the two drift, the app and
  // the extension would disagree about who is running.
  const shipped = normalizeRoster(JSON.parse(readFileSync(ROSTER_FILE, "utf8")));
  assert.deepEqual(shipped, DEFAULT_ROSTER);
});

// ----------------------------------------------------------------- repairing

test("malformed JSON yields the default, not an empty window", () => {
  const a = root();
  write(a, "{ not json at all");
  assert.deepEqual(readRoster(a).map((x) => x.soul), ["pi", "shelly"]);
});

test("a roster with no usable entries falls back instead of running nothing", () => {
  const a = root();
  write(a, JSON.stringify([{ nope: 1 }, "string", null, { soul: "" }]));
  assert.deepEqual(readRoster(a).map((x) => x.soul), ["pi", "shelly"]);
});

test("a soul name that could climb out of souls/ is dropped, not sanitized", () => {
  // The name becomes a path segment. Rewriting "../etc" into something
  // adjacent that still resolves is worse than refusing it.
  const bad = ["../escape", "a/b", "..", "with space", "UPPER!", "x".repeat(40), ".hidden"];
  const r = normalizeRoster(bad.map((soul) => ({ soul })));
  assert.deepEqual(r, DEFAULT_ROSTER, "every bad name dropped, so the default applies");

  const mixed = normalizeRoster([{ soul: "../escape" }, { soul: "good" }]);
  assert.deepEqual(mixed.map((a) => a.soul), ["good"]);
});

test("an uppercase soul name is folded, because souls/ is one directory", () => {
  assert.equal(normalizeRoster([{ soul: "  Shelly  " }])[0]!.soul, "shelly");
});

test("a duplicate soul is taken once: two processes on one soul directory would race", () => {
  const r = normalizeRoster([{ soul: "pi" }, { soul: "pi", label: "second" }]);
  assert.equal(r.length, 1);
  assert.equal(r[0]!.label, "pi");
});

test("junk fields are repaired to usable values", () => {
  const r = normalizeRoster([
    { soul: "a", hueShift: "banana", label: 42, ownsRooms: "yes", autostart: 0 },
  ])[0]!;
  assert.equal(r.hueShift, 0, "unparseable hue becomes no shift");
  assert.equal(r.label, "a", "a non-string label falls back to the soul name");
  assert.equal(r.ownsRooms, false, "only a real true grants posting");
  assert.equal(r.autostart, false, "but autostart is opt-out, so 0 disables it");
});

test("hueShift is clamped to one turn either way", () => {
  assert.equal(normalizeRoster([{ soul: "a", hueShift: 9000 }])[0]!.hueShift, 180);
  assert.equal(normalizeRoster([{ soul: "a", hueShift: -9000 }])[0]!.hueShift, -180);
  assert.equal(normalizeRoster([{ soul: "a", hueShift: -38.4 }])[0]!.hueShift, -38);
});

test("a long label is cut rather than allowed to push the tab strip around", () => {
  assert.equal(normalizeRoster([{ soul: "a", label: "z".repeat(99) }])[0]!.label.length, 32);
});

// -------------------------------------------------------------------- lookups

test("only one agent owns the rooms, even if the file claims two", () => {
  // One account, one handle. Two agents posting as it is how a presence
  // turns into a feed nobody can follow.
  const r = normalizeRoster([
    { soul: "a", ownsRooms: true },
    { soul: "b", ownsRooms: true },
  ]);
  assert.equal(roomsOwner(r), "a", "the first claim wins and is the only one asked for");
});

test("roomsOwner is null when nobody owns them", () => {
  assert.equal(roomsOwner(normalizeRoster([{ soul: "a" }])), null);
});

test("findAgent returns null rather than throwing on an unknown soul", () => {
  assert.equal(findAgent(DEFAULT_ROSTER, "nobody"), null);
  assert.equal(findAgent(DEFAULT_ROSTER, "shelly")!.ownsRooms, true);
});

// ----------------------------------------------------------- model ceilings
// Auto-routing to the expensive model is the largest avoidable cost in the
// package, so the ceiling is roster data rather than a constant.

test("the self-modifying agent may reach Opus; the one writing posts may not", () => {
  const r = readRoster(".");
  assert.equal(tierCeiling(r, "pi"), "hard", "it rewrites its own source — a bad edit costs more than tokens");
  assert.equal(tierCeiling(r, "shelly"), "daily", "reading rooms and writing in a voice is Sonnet work");
});

test("an unknown agent gets the cheap ceiling, not the dear one", () => {
  assert.equal(tierCeiling(readRoster("."), "nobody"), "daily");
});

test("a typo in maxTier caps at the cheap tier", () => {
  // A misspelling should not quietly put an agent on Opus for a week.
  for (const bad of ["Hard", "opus", "HARD", "expensive", "", null, 7]) {
    assert.equal(normalizeRoster([{ soul: "a", maxTier: bad }])[0]!.maxTier, "daily", String(bad));
  }
  assert.equal(normalizeRoster([{ soul: "a", maxTier: "hard" }])[0]!.maxTier, "hard");
});

test("reflectEvery is per agent, and falls back rather than defaulting to zero", () => {
  assert.equal(normalizeRoster([{ soul: "a", reflectEvery: 8 }])[0]!.reflectEvery, 8);
  assert.equal(normalizeRoster([{ soul: "a" }])[0]!.reflectEvery, null, "null means use the global setting");
  assert.equal(normalizeRoster([{ soul: "a", reflectEvery: "nonsense" }])[0]!.reflectEvery, null);
  assert.equal(normalizeRoster([{ soul: "a", reflectEvery: -5 }])[0]!.reflectEvery, null);
});

test("the shipped roster reviews the self-modifying agent more often", () => {
  const r = readRoster(".");
  const pi = findAgent(r, "pi")!;
  const shelly = findAgent(r, "shelly")!;
  assert.ok(pi.reflectEvery! < shelly.reflectEvery!, "Keel earns the extra reviews; she does not need them");
});
