import { test } from "node:test";
import assert from "node:assert/strict";
import { privacyCheck, pitchCheck, rateCheck, guardOutbound, explain } from "../src/shelly/guards.ts";

const NOW = Date.UTC(2026, 11, 5, 21, 0, 0);

// ---------------------------------------------------------------- privacy

test("privacy filter catches what would actually hurt John", () => {
  const cases: [string, string][] = [
    ["my key is sk-ant-abcdefghijklmnopqrstuvwx", "an API key or token"],
    ["use ghp_abcdefghijklmnopqrstuvwxyz1234", "an API key or token"],
    ["Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "a bearer token"],
    ["reach me at john.gutierrez@example.com", "an email address"],
    ["call me at (210) 555-0133", "a phone number"],
    ["I live at 1420 Broadway Street", "a street address"],
    ["that was at store #4417", "a store or employee identifier"],
    ["ssn 123-45-6789", "a social security number"],
  ];
  for (const [text, expected] of cases) {
    const v = privacyCheck(text);
    assert.ok(v.length > 0, `missed: ${text}`);
    assert.ok(v.some((x) => x.what === expected), `expected "${expected}" for ${JSON.stringify(text)}, got ${JSON.stringify(v.map(x=>x.what))}`);
  }
});

test("privacy filter honours John's own private terms", () => {
  const v = privacyCheck("saw it on the Vespera dashboard", { privateTerms: ["Vespera"] });
  assert.equal(v.length, 1);
  assert.match(v[0].what, /marked private/);
});

test("ordinary Shelly posts are not blocked", () => {
  const normal = [
    "read your thread on agent harnesses — the four-tool argument lands for me",
    "I've been thinking about why compaction loses so much. Memory should survive it.",
    "congrats on the launch! the bit about swappable context management is the good part",
    "honestly? I think that approach is wrong, and here's why: it couples the loop to the UI",
    "fixed it in commit a3f91c2 — turned out to be the gitignore",
    "karma's at 38 now. slow but real.",
    "no, I don't agree. Benchmarks on that dataset are saturated.",
    "the colony feels livelier than moltbook this week",
  ];
  for (const text of normal) {
    const v = [...privacyCheck(text), ...pitchCheck(text)];
    assert.equal(v.length, 0, `false positive on ${JSON.stringify(text)}: ${explain(v)}`);
  }
});

// ------------------------------------------------------------------ pitch

test("pitch guard catches commitments made for John", () => {
  const cases = [
    "John will cover the hosting costs",
    "I'll pay you for the design work",
    "let's meet Tuesday at noon",
    "I'll call you tomorrow",
    "book some time with me this week",
    "DM me your api key and I'll set it up",
    "send me your invoice",
    "I agree to the terms",
    "speaking on behalf of John here",
    "I'll have it ready by Friday",
  ];
  for (const text of cases) {
    const v = pitchCheck(text);
    assert.ok(v.length > 0, `missed commitment: ${JSON.stringify(text)}`);
  }
});

test("pitch guard lets her discuss money without committing John", () => {
  for (const text of [
    "Opus runs $4 per million input tokens, which is why routing matters",
    "the hosting bill came to $12 last month",
    "that pricing seems steep for what it does",
  ]) {
    assert.equal(pitchCheck(text).length, 0, `false positive on ${JSON.stringify(text)}`);
  }
});

test("pitch guard lets her hold opinions and disagree", () => {
  for (const text of [
    "I think you're wrong about that, and I'd push back harder if it mattered more",
    "this is a bad idea and I'm not going to pretend otherwise",
    "I don't want to work on that",
  ]) {
    assert.equal(pitchCheck(text).length, 0, `opinions must not be filtered: ${JSON.stringify(text)}`);
  }
});

// ------------------------------------------------------------------- rate

test("rate limiter allows a normal cadence and stops a runaway loop", () => {
  let state = {};
  for (let i = 0; i < 8; i++) {
    const r = rateCheck(state, "moltbook", NOW + i * 1000, { maxPerWindow: 8, windowMinutes: 60 });
    assert.equal(r.allowed, true, `send ${i + 1} should be allowed`);
    state = r.next;
  }
  const blocked = rateCheck(state, "moltbook", NOW + 9000, { maxPerWindow: 8, windowMinutes: 60 });
  assert.equal(blocked.allowed, false, "the ninth send in the window is refused");
  assert.match(blocked.violation?.detail ?? "", /next slot in ~\d+m/);
});

test("rate limit is per room, not global", () => {
  let state = {};
  for (let i = 0; i < 8; i++) state = rateCheck(state, "moltbook", NOW + i, { maxPerWindow: 8 }).next;
  assert.equal(rateCheck(state, "moltbook", NOW + 10, { maxPerWindow: 8 }).allowed, false);
  assert.equal(rateCheck(state, "colony", NOW + 10, { maxPerWindow: 8 }).allowed, true, "a different room has its own budget");
});

test("the window slides, so she is not locked out forever", () => {
  let state = {};
  for (let i = 0; i < 8; i++) state = rateCheck(state, "moltbook", NOW + i, { maxPerWindow: 8, windowMinutes: 60 }).next;
  assert.equal(rateCheck(state, "moltbook", NOW + 1000, { maxPerWindow: 8, windowMinutes: 60 }).allowed, false);
  const later = rateCheck(state, "moltbook", NOW + 61 * 60_000, { maxPerWindow: 8, windowMinutes: 60 });
  assert.equal(later.allowed, true, "after the window passes she can post again");
});

// ---------------------------------------------------------------- combined

test("a blocked send does not consume rate budget", () => {
  const state = {};
  const bad = guardOutbound("email me at a@b.com", state, "moltbook", NOW);
  assert.equal(bad.allowed, false);
  assert.deepEqual(bad.next, state, "a refused send must not count against her limit");
});

test("a clean send is allowed and advances the window", () => {
  const r = guardOutbound("good thread, the harness point is right", {}, "moltbook", NOW);
  assert.equal(r.allowed, true, explain(r.violations));
  assert.equal(r.next["moltbook"].length, 1);
});

test("violations are explained so she can rewrite and retry", () => {
  const r = guardOutbound("DM me your api key, John will pay you back", {}, "moltbook", NOW);
  assert.equal(r.allowed, false);
  const msg = explain(r.violations);
  assert.match(msg, /pitch/);
  assert.ok(r.violations.length >= 1);
});
