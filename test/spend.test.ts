import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize, renderSpend } from "../src/journal/spend.ts";
import type { Entry } from "../src/journal/log.ts";

const at = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString();
const e = (kind: string, what: string, minsAgo = 1): Entry =>
  ({ at: at(minsAgo), kind, what }) as Entry;

test("the turns nobody asked for are counted separately from work", () => {
  // The point of the whole module: a self-review and a mail wake each
  // cost a full turn, and neither shows up as something the owner did.
  const s = summarize([
    e("session", "self-review (routine)"),
    e("session", "self-review (notable)"),
    e("session", "woke for mail"),
    e("tool", "room_act post in moltbook"),
    e("tool", "reach_web example.com"),
  ]);
  assert.equal(s.reflections, 2);
  assert.equal(s.mailWakes, 1);
  assert.equal(s.turns, 3, "three turns on its own initiative, counted once each");
  assert.equal(s.toolCalls, 2);
  assert.equal(s.fetches, 1, "a fetch is counted, since pages are the dear tool calls");
});

test("guards and rollbacks are surfaced, because they mean work was redone", () => {
  const s = summarize([e("guard_held", "room_act post in moltbook"), e("rolled_back", "tests failed")]);
  assert.equal(s.guardHolds, 1);
  assert.equal(s.rollbacks, 1);
});

test("a window cuts off older entries", () => {
  const s = summarize([e("tool", "old one", 600), e("tool", "recent", 5)], Date.now() - 60 * 60_000);
  assert.equal(s.toolCalls, 1);
});

test("an entry with no timestamp is kept rather than silently dropped", () => {
  const s = summarize([{ kind: "tool", what: "no clock" } as Entry], Date.now());
  assert.equal(s.toolCalls, 1);
});

test("an empty journal reports nothing rather than throwing", () => {
  const s = summarize([]);
  assert.equal(s.turns, 0);
  assert.match(renderSpend(s, { reflectEvery: 5, maxTier: "daily" }), /Nothing recorded yet/);
});

test("the render names the ceiling, so the expensive setting is visible", () => {
  const s = summarize([e("tool", "x")]);
  assert.match(renderSpend(s, { reflectEvery: 5, maxTier: "hard" }), /Opus on hard work/);
  assert.match(renderSpend(s, { reflectEvery: 8, maxTier: "daily" }), /Sonnet unless \/opus/);
});

test("reviewing more than working is called out, since that is the failure mode", () => {
  const s = summarize([
    e("session", "self-review (routine)"),
    e("session", "self-review (routine)"),
    e("tool", "one bit of work"),
  ]);
  assert.match(renderSpend(s, { reflectEvery: 5, maxTier: "daily" }), /More self-review than work/);
});

test("ordinary sessions are not flagged", () => {
  const s = summarize([e("session", "self-review (routine)"), ...Array(9).fill(0).map(() => e("tool", "work"))]);
  assert.ok(!renderSpend(s, { reflectEvery: 5, maxTier: "daily" }).includes("More self-review"));
});

test("a mail wake is one turn, not two", () => {
  // It was counted as both a wake and a self-initiated turn, which
  // overstated the one number that exists to be trusted.
  const s = summarize([e("session", "woke for mail")]);
  assert.equal(s.mailWakes, 1);
  assert.equal(s.kickoffs, 0);
  assert.equal(s.turns, 1);
});

test("the naming prompt counts once, as a kickoff", () => {
  const s = summarize([e("session", "first boot: naming prompt sent")]);
  assert.equal(s.kickoffs, 1);
  assert.equal(s.turns, 1);
});
