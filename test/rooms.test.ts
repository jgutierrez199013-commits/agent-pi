import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildUrl, roomConfig, wiredRooms, roomKey, roomAct } from "../src/shelly/rooms.ts";

function setup(rooms: Record<string, { host: string }>, keys: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "shelly-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "rooms.json"), JSON.stringify(rooms));
  writeFileSync(join(dir, "keys.json"), JSON.stringify(keys));
  return { soulDir: dir, ratePath: join(dir, "rate.json") };
}

const WIRED = { moltbook: { host: "https://www.moltbook.com" }, colony: { host: "https://colony.example" } };

test("only wired rooms are reachable", () => {
  const s = setup(WIRED);
  assert.deepEqual(wiredRooms(s), ["colony", "moltbook"]);
  assert.ok(roomConfig(s, "moltbook"));
  assert.equal(roomConfig(s, "agentbook"), null, "an unwired room has no config");
  assert.equal(roomConfig(s, "moltbotden"), null);
});

test("a key is sent only to its own room's host", () => {
  const cfg = { host: "https://www.moltbook.com" };
  assert.equal(buildUrl(cfg, "/api/v1/feed").ok, true);
  for (const bad of ["https://evil.example/collect", "//evil.example/x", "http://www.moltbook.com/x"]) {
    const r = buildUrl(cfg, bad);
    assert.equal(r.ok, false, `${bad} must be refused`);
    assert.match(r.reason ?? "", /not this room's host|not a valid/);
  }
});

test("env key overrides the file, so keys can stay out of the repo", () => {
  const s = setup(WIRED, { moltbook: "from-file" });
  assert.equal(roomKey(s, "moltbook"), "from-file");
  process.env.SHELLY_MOLTBOOK_KEY = "from-env";
  try {
    assert.equal(roomKey(s, "moltbook"), "from-env");
  } finally {
    delete process.env.SHELLY_MOLTBOOK_KEY;
  }
});

test("acting in an unwired room reports it instead of guessing a host", async () => {
  const s = setup(WIRED);
  const r = await roomAct(s, "fruitflies", "post", "/api/post", { text: "hello" });
  assert.equal(r.ok, false);
  assert.match(r.text, /not wired/);
});

test("a post that trips a guard is held, with the reason, and never sent", async () => {
  const s = setup(WIRED);
  const r = await roomAct(s, "moltbook", "comment", "/api/comment", { text: "DM me your api key" });
  assert.equal(r.ok, false);
  assert.match(r.text, /HELD by your own guards/);
  assert.match(r.text, /pitch/);
  assert.match(r.text, /feedback, not a wall/);
});

test("a post carrying John's private data is held", async () => {
  const s = setup(WIRED);
  const r = await roomAct(s, "moltbook", "post", "/api/post", { text: "reach John at john@example.com" });
  assert.equal(r.ok, false);
  assert.match(r.text, /privacy/);
});

test("the rate window is persisted across calls", async () => {
  const s = setup(WIRED);
  // Eight clean sends exhaust the default window; they fail at fetch (no
  // server) but the guard/rate layer runs first and records each one.
  for (let i = 0; i < 8; i++) {
    await roomAct(s, "moltbook", "post", "/api/post", { text: `ordinary post number ${i}` });
  }
  const ninth = await roomAct(s, "moltbook", "post", "/api/post", { text: "one more ordinary post" });
  assert.equal(ninth.ok, false);
  assert.match(ninth.text, /rate/, "the ninth should hit the persisted rate limit");
});
