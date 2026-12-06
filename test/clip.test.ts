import { test } from "node:test";
import assert from "node:assert/strict";
import { clip } from "../src/memory/clip.ts";

test("clip leaves short text alone", () => {
  assert.equal(clip("abc", 3), "abc");
});

test("clip marks a cut and says how much was lost", () => {
  assert.equal(clip("abcdefghij", 4), "abcd… [+6 chars cut]");
});
