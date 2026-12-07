import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseInbox,
  localName,
  clampBody,
  wakeText,
  backoffMs,
  shouldPoll,
  freshPoll,
  type Attachment,
} from "../src/relay/protocol.ts";

const att = (over: Partial<Attachment> = {}): Attachment => ({
  key: "drop/2026-12-07T05-53-48-533Z-5a4z3kds.txt",
  name: "notes.txt",
  type: "text/plain",
  bytes: 42,
  ...over,
});

test("a normal payload parses, with the id arriving as a string", () => {
  // Postgres bigint comes over JSON as a string; the relay sorts by id.
  const got = parseInbox(
    { messages: [{ id: "7", body: "second" }, { id: "3", body: "first" }] },
    "pi",
  );
  assert.deepEqual(got.map((m) => m.id), [3, 7]);
  assert.equal(got[0].body, "first");
});

test("a message for the other agent is never delivered here", () => {
  const got = parseInbox({ messages: [{ id: "1", body: "for her", agent: "shelly" }] }, "pi");
  assert.deepEqual(got, []);
});

test("junk produces no messages rather than half-built ones", () => {
  for (const payload of [null, undefined, {}, { messages: null }, { messages: "nope" }, { messages: [1, "x", null] }]) {
    assert.deepEqual(parseInbox(payload, "pi"), [], JSON.stringify(payload));
  }
  // No body and no attachment is nothing to say.
  assert.deepEqual(parseInbox({ messages: [{ id: "1", body: "   " }] }, "pi"), []);
  // A non-positive or unparseable id is not addressable.
  assert.deepEqual(parseInbox({ messages: [{ id: "0", body: "x" }, { id: "x", body: "y" }] }, "pi"), []);
});

test("a message with only an attachment still arrives", () => {
  const got = parseInbox({ messages: [{ id: "1", body: "", files: [att()] }] }, "pi");
  assert.equal(got.length, 1);
  assert.equal(got[0].attachments.length, 1);
});

test("an attachment key outside drop/ is dropped", () => {
  const bad = [
    att({ key: "secrets/id_rsa" }),
    att({ key: "drop/../../etc/passwd" }),
    att({ key: "" }),
    att({ key: "drop/has space.txt" }),
  ];
  for (const f of bad) {
    const got = parseInbox({ messages: [{ id: "1", body: "hi", files: [f] }] }, "pi");
    assert.deepEqual(got[0].attachments, [], f.key);
  }
});

test("created_at is used when the server sends it", () => {
  const got = parseInbox({ messages: [{ id: "1", body: "x", created_at: "2026-12-07T05:53:49.723Z" }] }, "pi");
  assert.equal(got[0].at, "2026-12-07T05:53:49.723Z");
});

test("a filename from a phone cannot escape drop/", () => {
  // Each of these must come back as a bare name with no separators.
  const names = [
    "../../.ssh/authorized_keys",
    "C:\\Windows\\System32\\drivers\\etc\\hosts",
    "/etc/passwd",
    "..",
    "...",
    "",
    "   ",
  ];
  for (const name of names) {
    const out = localName(att({ name }));
    assert.ok(!out.includes("/"), `${name} -> ${out}`);
    assert.ok(!out.includes("\\"), `${name} -> ${out}`);
    assert.ok(!out.startsWith("."), `${name} -> ${out}`);
    assert.ok(out.length > 0, `${name} -> empty`);
  }
});

test("two files with the same name do not land on top of each other", () => {
  const a = localName(att({ key: "drop/2026-12-07T05-53-48-533Z-aaaaaaaa.jpg", name: "IMG_0001.jpg" }));
  const b = localName(att({ key: "drop/2026-12-07T05-53-49-999Z-bbbbbbbb.jpg", name: "IMG_0001.jpg" }));
  assert.notEqual(a, b);
  assert.ok(a.endsWith("IMG_0001.jpg"));
});

test("a long reply is cut and says so", () => {
  const out = clampBody("x".repeat(20_000));
  assert.ok(out.length < 20_000);
  assert.match(out, /\[cut: \d+ more characters\]/);
  assert.equal(clampBody("short"), "short");
});

test("the wake text names staged files, and admits when it has none", () => {
  const msgs = parseInbox({ messages: [{ id: "4", body: "look at this", files: [att()] }] }, "pi");
  const staged = wakeText(msgs, new Map([[4, ["abc-notes.txt"]]]));
  assert.match(staged, /already in drop\/: abc-notes\.txt/);
  assert.match(staged, /relay_say/);

  // A download that failed must not be reported as if the file were there.
  const missing = wakeText(msgs, new Map());
  assert.match(missing, /could not be downloaded/);
  assert.doesNotMatch(missing, /already in drop/);
});

test("backoff climbs and then stops climbing", () => {
  assert.equal(backoffMs(0, 8_000), 8_000);
  assert.equal(backoffMs(1, 8_000), 16_000);
  assert.ok(backoffMs(20, 8_000) <= 5 * 60_000);
  // Monotonic, so a flapping connection cannot speed the loop up.
  let prev = 0;
  for (let f = 0; f < 12; f++) {
    const ms = backoffMs(f, 8_000);
    assert.ok(ms >= prev, `failures=${f}`);
    prev = ms;
  }
});

test("polling waits while the agent is busy", () => {
  const s = freshPoll();
  assert.equal(shouldPoll(s, 1_000, true), false);
  assert.equal(shouldPoll(s, 1_000, false), true);
  assert.equal(shouldPoll({ ...s, quietUntil: 2_000 }, 1_000, false), false);
});
