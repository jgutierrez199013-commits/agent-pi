import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldReflect, isNotable, looksLikeCorrection } from "../src/soul/reflection.ts";

test("an ordinary turn does not trigger a review", () => {
  const d = shouldReflect({ turnsSince: 1, notable: false, interval: 5 });
  assert.equal(d.reflect, false);
  assert.equal(d.reason, "waiting");
});

test("the cadence catches slow drift", () => {
  assert.equal(shouldReflect({ turnsSince: 4, notable: false, interval: 5 }).reflect, false);
  const d = shouldReflect({ turnsSince: 5, notable: false, interval: 5 });
  assert.equal(d.reflect, true);
  assert.equal(d.reason, "cadence");
});

test("something notable reviews immediately, without waiting for the cadence", () => {
  const d = shouldReflect({ turnsSince: 1, notable: true, interval: 5 });
  assert.equal(d.reflect, true);
  assert.equal(d.reason, "notable", "a failure on turn 2 must not wait until turn 5");
});

test("interval 0 disables the cadence but keeps notable reviews", () => {
  assert.equal(shouldReflect({ turnsSince: 99, notable: false, interval: 0 }).reflect, false);
  assert.equal(shouldReflect({ turnsSince: 0, notable: true, interval: 0 }).reflect, true);
});

test("the events that earn an immediate review are the ones worth learning from", () => {
  for (const k of ["rolled_back", "refused", "tests_red", "floor_blocked", "user_correction", "guard_held"]) {
    assert.equal(isNotable(k), true, `${k} should be notable`);
  }
  for (const k of ["committed", "session", "memory", "tool", ""]) {
    assert.equal(isNotable(k), false, `${k} should not be notable`);
  }
});

test("corrections from John are recognised", () => {
  for (const t of [
    "no, that's not what I meant",
    "don't commit straight to main",
    "actually use the other approach",
    "stop doing that",
    "from now on ask me first",
    "that's wrong",
  ]) {
    assert.equal(looksLikeCorrection(t), true, `should read as a correction: ${JSON.stringify(t)}`);
  }
});

test("ordinary requests are not mistaken for corrections", () => {
  for (const t of [
    "add a test for the memory engine",
    "what does the gate do?",
    "pull the shelly repo and look at her room code",
    "thanks, that worked",
  ]) {
    assert.equal(looksLikeCorrection(t), false, `should not read as a correction: ${JSON.stringify(t)}`);
  }
});

test("a long brief is not treated as a correction even if it contains the words", () => {
  const brief = "Here is the plan. " + "Do not worry about performance yet. ".repeat(20);
  assert.ok(brief.length > 400);
  assert.equal(looksLikeCorrection(brief), false);
});
