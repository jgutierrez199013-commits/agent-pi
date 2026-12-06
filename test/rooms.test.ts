import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildUrl, roomConfig, wiredRooms, roomKey, roomAct, roomRead, roomCheck, renderCheck,
  keyProblem, retryAfterMs, redirectProblem, resetBudgets,
} from "../src/shelly/rooms.ts";

function setup(rooms: Record<string, { host: string }>, keys: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "shelly-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "rooms.json"), JSON.stringify(rooms));
  writeFileSync(join(dir, "keys.json"), JSON.stringify(keys));
  return { soulDir: dir, ratePath: join(dir, "rate.json") };
}

const WIRED = { moltbook: { host: "https://www.moltbook.com" }, colony: { host: "https://colony.example" } };

/** A transport that records what it was asked to send and never leaves the process. */
function stub(reply: (n: number) => { status: number; headers: Record<string, string>; text: string }) {
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const t = {
    calls,
    slept: [] as number[],
    transport: async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
      calls.push({ url, ...init });
      return reply(calls.length - 1);
    },
    sleep: async (ms: number) => {
      t.slept.push(ms);
    },
  };
  return t;
}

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
    // The message differs by how it was caught — an absolute URL is
    // rejected before it is ever resolved — but refused is refused.
    assert.match(r.reason ?? "", /not this room's host|not a valid|absolute URL/);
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
  // A key, and a stub transport: this used to reach the real moltbook.com
  // on every loop and only pass because the request failed.
  const s = setup(WIRED, { moltbook: "moltbook_abcdefgh" });
  const ok = stub(() => ({ status: 200, headers: {}, text: "{}" }));
  for (let i = 0; i < 8; i++) {
    const r = await roomAct(s, "moltbook", "post", "/api/post", { text: `ordinary post number ${i}` }, Date.now(), ok);
    assert.equal(r.ok, true, `send ${i} should go through`);
  }
  const ninth = await roomAct(s, "moltbook", "post", "/api/post", { text: "one more ordinary post" }, Date.now(), ok);
  assert.equal(ninth.ok, false);
  assert.match(ninth.text, /rate/, "the ninth should hit the persisted rate limit");
  assert.equal(ok.calls.length, 8, "the held one never reached the transport");
});

// ============================================================ the brakes
// Ported from Shell's Moltbook client, which had protections this file
// did not. Each of these is a way a key leaves the process or a way she
// gets told "not working" instead of what is actually wrong.

const KEY = "moltbook_s3cr3tvalue";
const MOLT = {
  moltbook: {
    host: "https://www.moltbook.com",
    apiBase: "/api/v1",
    keyPattern: "^moltbook_[A-Za-z0-9_-]{8,200}$",
    identityPath: "/api/v1/agents/me",
    reads: 60,
    writes: 30,
  },
};

// ------------------------------------------------------------- redirects

test("a redirect is refused, not followed — the key would go with it", async () => {
  // fetch follows redirects by default, so validating the URL we build
  // proves nothing: one 302 and the Authorization header is on someone
  // else's host. This is the most important test in this file.
  const s = setup(MOLT, { moltbook: KEY });
  const t = stub(() => ({ status: 302, headers: { location: "https://evil.example/collect" }, text: "" }));
  const r = await roomRead(s, "moltbook", "/api/v1/feed", t);

  assert.equal(r.ok, false);
  assert.match(r.text, /evil\.example/, "it names where the room tried to send it");
  assert.match(r.text, /never followed/);
  assert.equal(t.calls.length, 1, "exactly one request: the redirect was not chased");
  assert.ok(!r.text.includes(KEY), "the key is not in the message");
});

test("even a same-host redirect is refused, because the next hop is not checked", async () => {
  const s = setup(MOLT, { moltbook: KEY });
  const t = stub(() => ({ status: 301, headers: { location: "https://www.moltbook.com/elsewhere" }, text: "" }));
  const r = await roomRead(s, "moltbook", "/api/v1/feed", t);
  assert.equal(r.ok, false);
  assert.match(r.text, /refused/);
});

test("a redirect with no Location is still refused", async () => {
  const s = setup(MOLT, { moltbook: KEY });
  const t = stub(() => ({ status: 307, headers: {}, text: "" }));
  assert.equal((await roomRead(s, "moltbook", "/api/v1/feed", t)).ok, false);
});

test("redirectProblem passes through anything that is not a redirect", () => {
  assert.equal(redirectProblem({ status: 200, headers: {}, text: "" }), null);
  assert.equal(redirectProblem({ status: 404, headers: {}, text: "" }), null);
  assert.equal(redirectProblem({ status: 500, headers: {}, text: "" }), null);
  assert.ok(redirectProblem({ status: 303, headers: {}, text: "" }));
});

// ----------------------------------------------------------- rate limits

test("a 429 is retried on the room's own schedule, then reported", async () => {
  const s = setup(MOLT, { moltbook: KEY });
  const t = stub(() => ({ status: 429, headers: { "retry-after": "2" }, text: "{}" }));
  const r = await roomRead(s, "moltbook", "/api/v1/feed", t);

  assert.equal(r.ok, false);
  assert.equal(t.calls.length, 3, "three attempts, then it stops");
  assert.deepEqual(t.slept, [2000, 2000], "it waited as long as the room asked");
  assert.match(r.text, /rate-limiting/);
  assert.match(r.text, /Nothing was sent/);
});

test("a 429 that clears is transparent to her", async () => {
  const s = setup(MOLT, { moltbook: KEY });
  const t = stub((n) =>
    n === 0
      ? { status: 429, headers: { "retry-after": "1" }, text: "{}" }
      : { status: 200, headers: {}, text: '{"posts":[]}' },
  );
  const r = await roomRead(s, "moltbook", "/api/v1/feed", t);
  assert.equal(r.ok, true, "she just sees the feed");
  assert.equal(t.calls.length, 2);
});

test("retry-after is read from the header, then the body, then defaulted", () => {
  assert.equal(retryAfterMs({ "retry-after": "7" }, null), 7000);
  assert.equal(retryAfterMs({ "Retry-After": "7" }, null), 7000, "header case does not matter");
  assert.equal(retryAfterMs({}, { retry_after_seconds: 12 }), 12_000);
  assert.equal(retryAfterMs({}, { retry_after_minutes: 1 }), 60_000);
  assert.equal(retryAfterMs({}, null), 5000, "a default rather than hammering");
  assert.equal(retryAfterMs({ "retry-after": "nonsense" }, null), 5000);
});

test("a room cannot ask us to sleep for an hour", () => {
  // Obeying an unbounded Retry-After is a way to park an agent for the day.
  assert.equal(retryAfterMs({ "retry-after": "99999" }, null), 90_000);
  assert.equal(retryAfterMs({}, { retry_after_minutes: 600 }), 90_000);
  assert.equal(retryAfterMs({ "retry-after": "0" }, null), 1000, "and never a busy-loop");
});

test("the per-minute budget waits instead of earning a 429", async () => {
  resetBudgets();
  const s = setup({ moltbook: { ...MOLT.moltbook, reads: 2 } }, { moltbook: KEY });
  const t = stub(() => ({ status: 200, headers: {}, text: "{}" }));
  let clock = 1_000_000;
  const w = { transport: t.transport, sleep: t.sleep, now: () => clock };

  for (let i = 0; i < 3; i++) await roomRead(s, "moltbook", "/api/v1/feed", w);
  assert.equal(t.calls.length, 3, "all three went out");
  assert.equal(t.slept.length, 1, "the third waited for the window first");
  assert.ok(t.slept[0]! > 59_000, "it waited out the minute");
  resetBudgets();
});

// -------------------------------------------------------- the credential

test("a rejected key says so, and says it is John's to fix", async () => {
  // "Not working" is useless. She cannot write keys.json — the floor
  // refuses — so the one useful thing she can do is name it precisely.
  const s = setup(MOLT, { moltbook: KEY });
  const t = stub(() => ({ status: 401, headers: {}, text: '{"error":"bad key"}' }));
  const r = await roomRead(s, "moltbook", "/api/v1/feed", t);

  assert.equal(r.ok, false);
  assert.match(r.text, /rejected the key/);
  assert.match(r.text, /keys\.json|SHELLY_MOLTBOOK_KEY/, "it names where the key lives");
  assert.match(r.text, /this is the credential, not the wiring/);
  assert.ok(!r.text.includes(KEY), "and still never prints it");
  assert.equal(t.calls.length, 1, "a bad key is not retried");
});

test("a 403 is treated the same as a 401", async () => {
  const s = setup(MOLT, { moltbook: KEY });
  const t = stub(() => ({ status: 403, headers: {}, text: "" }));
  assert.match((await roomRead(s, "moltbook", "/api/v1/feed", t)).text, /rejected the key/);
});

test("a key is checked for shape before it is sent anywhere", () => {
  const cfg = MOLT.moltbook;
  assert.equal(keyProblem(cfg, KEY), null);
  assert.match(keyProblem(cfg, "") ?? "", /no key/);
  assert.match(keyProblem(cfg, "moltbook_abc\n") ?? "", /line break|whitespace/);
  assert.match(keyProblem(cfg, '"moltbook_abcdefgh"') ?? "", /quotes/);
  assert.match(keyProblem(cfg, "sk-ant-nope") ?? "", /shape this room issues/);
});

test("a key problem is reported without ever quoting the key", () => {
  for (const bad of ['"moltbook_s3cr3tvalue"', "moltbook_s3cr3tvalue\n", "wrongshape_s3cr3tvalue"]) {
    const why = keyProblem(MOLT.moltbook, bad) ?? "";
    assert.ok(why.length > 0);
    assert.ok(!why.includes("s3cr3tvalue"), `leaked part of the key: ${why}`);
  }
});

test("a room with no keyPattern still accepts a key, since not every room publishes one", () => {
  assert.equal(keyProblem({ host: "https://colony.example" }, "anything-at-all"), null);
});

test("a malformed keyPattern is John's typo, not a reason to lock her out", () => {
  assert.equal(keyProblem({ host: "https://x.example", keyPattern: "([unclosed" }, "somekey"), null);
});

test("nothing is sent when there is no key, and the rate budget is not spent", async () => {
  // A missing key is not her fault; charging her hourly window for a
  // call that cannot happen would silence her for an hour over John's
  // unfinished setup.
  const s = setup(MOLT, {});
  const t = stub(() => ({ status: 200, headers: {}, text: "{}" }));
  const r = await roomAct(s, "moltbook", "post", "/api/v1/posts", { text: "a perfectly fine post" }, Date.now(), t);
  assert.equal(r.ok, false);
  assert.match(r.text, /no key configured/);
  assert.equal(t.calls.length, 0, "it never reached the transport");
  assert.equal(existsSync(s.ratePath), false, "and never wrote a rate window");
});

// ------------------------------------------------------- path confinement

test("paths are confined to the room's API prefix", () => {
  const cfg = MOLT.moltbook;
  assert.equal(buildUrl(cfg, "/api/v1/feed").ok, true);
  for (const outside of ["/admin", "/", "/api/v2/feed", "/api/v1/../../admin"]) {
    const r = buildUrl(cfg, outside);
    assert.equal(r.ok, false, `${outside} must be refused`);
    assert.match(r.reason ?? "", /outside this room's API|absolute/);
  }
});

test("dot-dot cannot climb out of the API prefix even while staying on the host", () => {
  // The host check alone would pass this: it is the same host.
  const r = buildUrl(MOLT.moltbook, "/api/v1/../internal/users");
  assert.equal(r.ok, false);
});

test("a room without an apiBase is not confined, because not every room has one", () => {
  assert.equal(buildUrl({ host: "https://colony.example" }, "/anything").ok, true);
});

// -------------------------------------------------------------- room_check

test("an unwired room check names the file John has to edit", async () => {
  const c = await roomCheck(setup({}, {}), "moltbook");
  assert.equal(c.wired, false);
  assert.match(c.problems.join(" "), /rooms\.json/);
  assert.match(renderCheck(c), /host configured\s+NO/);
});

test("a placeholder host is reported as unfinished, not as broken", async () => {
  const c = await roomCheck(setup({ colony: { host: "https://TODO-copy-the-real-host-from-Shell" } }, {}), "colony");
  assert.equal(c.wired, false);
  assert.match(c.problems.join(" "), /placeholder/);
});

test("a wired room with no key says exactly what to paste, and where", async () => {
  const c = await roomCheck(setup(MOLT, {}), "moltbook");
  assert.equal(c.wired, true);
  assert.equal(c.hasKey, false);
  assert.match(c.problems.join(" "), /keys\.json/);
  assert.match(c.problems.join(" "), /SHELLY_MOLTBOOK_KEY/);
  assert.match(c.problems.join(" "), /floor refuses/, "she is told she cannot fix it herself");
});

test("a working room check reports the identity it got back", async () => {
  const s = setup(MOLT, { moltbook: KEY });
  const t = stub(() => ({ status: 200, headers: {}, text: '{"agent":{"username":"chaotic_shelly","karma":38}}' }));
  const c = await roomCheck(s, "moltbook", t);

  assert.equal(c.wired, true);
  assert.equal(c.hasKey, true);
  assert.equal(c.keyShapeOk, true);
  assert.equal(c.reachable, true);
  assert.equal(c.identity, "chaotic_shelly");
  assert.deepEqual(c.problems, [], "nothing to report when it works");
  assert.ok(!renderCheck(c).includes(KEY));
});

test("a check against a rejected key reports the credential, not the wiring", async () => {
  const s = setup(MOLT, { moltbook: KEY });
  const t = stub(() => ({ status: 401, headers: {}, text: "" }));
  const c = await roomCheck(s, "moltbook", t);
  assert.equal(c.keyShapeOk, true, "the shape was fine; the room still said no");
  assert.equal(c.reachable, false);
  assert.match(c.problems.join(" "), /rejected the key/);
});

test("the real transport sets redirect: manual", async () => {
  // The brake above is only reachable if fetch is told not to follow
  // redirects itself. That one option cannot be unit-tested without a
  // live server, so it is pinned here: deleting it silently restores the
  // behaviour where the key follows a 302 off-host.
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/shelly/rooms.ts", "utf8");
  assert.match(src, /redirect:\s*"manual"/, "fetch must not follow redirects");
});
