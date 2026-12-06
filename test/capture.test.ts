import { test } from "node:test";
import assert from "node:assert/strict";
import { harvestMessages, describeShape } from "../src/memory/capture.ts";
import { Journal } from "../src/journal/log.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("harvests from a messages array", () => {
  const got = harvestMessages({ messages: [{ role: "user", content: "hello there" }] });
  assert.equal(got.length, 1);
  assert.equal(got[0].role, "user");
  assert.equal(got[0].text, "hello there");
});

test("harvests from structured content parts", () => {
  const got = harvestMessages({
    message: { role: "assistant", content: [{ type: "text", text: "part one" }, { type: "text", text: "part two" }] },
  });
  assert.equal(got.length, 1);
  assert.equal(got[0].text, "part one\npart two");
});

test("harvests from a bare text field", () => {
  const got = harvestMessages({ role: "assistant", text: "direct text" });
  assert.equal(got[0].text, "direct text");
});

test("ignores empty and malformed payloads without throwing", () => {
  for (const bad of [null, undefined, 42, "str", {}, { messages: [] }, { message: {} }, { content: [] }]) {
    assert.doesNotThrow(() => harvestMessages(bad));
    assert.equal(harvestMessages(bad).length, 0, `expected no harvest from ${JSON.stringify(bad)}`);
  }
});

test("describeShape reports structure without leaking contents", () => {
  const shape = describeShape({ secretToken: "sk-live-abc123", items: [1, 2], nested: { a: 1 }, nil: null });
  assert.equal(shape.secretToken, "string");
  assert.equal(shape.items, "array[2]");
  assert.equal(shape.nested, "object");
  assert.equal(shape.nil, "null");
  assert.ok(!JSON.stringify(shape).includes("sk-live"), "must not echo values");
});

test("journal appends and tails", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-journal-"));
  const j = new Journal(join(dir, "journal.jsonl"));
  j.write("decision", "chose branch-and-PR over auto-merge", { scope: "self" });
  j.write("memory", "stored 3 episodes");
  const tail = j.tail(10);
  assert.equal(tail.length, 2);
  assert.equal(tail[0].kind, "decision");
  assert.deepEqual(tail[0].detail, { scope: "self" });
  assert.ok(tail[1].at.endsWith("Z"));
});

test("journal construction does no I/O, so a bad path cannot break startup", () => {
  // A regular file used as a parent directory -> ENOTDIR, fails fast.
  const dir = mkdtempSync(join(tmpdir(), "pi-journal-bad-"));
  const blocker = join(dir, "not-a-dir");
  writeFileSync(blocker, "x");
  const bad = join(blocker, "journal.jsonl");

  assert.doesNotThrow(() => new Journal(bad), "constructor must never throw");
  const j = new Journal(bad);
  assert.doesNotThrow(() => j.write("error", "should be swallowed"));
  assert.doesNotThrow(() => j.write("error", "second write must not retry forever"));
  assert.deepEqual(j.tail(), [], "tail of an unwritable journal is empty, not an error");
});
