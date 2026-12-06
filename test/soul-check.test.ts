import { test } from "node:test";
import assert from "node:assert/strict";
import { drift, missing, report } from "../pi/faculties/soul-check.ts";

test("drift flags modified and untracked soul files, skips log and local", () => {
  const p = drift(" M souls/pi/soul.md\n?? souls/pi/goals.md\n M souls/pi/history.log\n?? souls/pi/private.local.md\n");
  assert.deepEqual(p.map((x) => x.path), ["souls/pi/soul.md", "souls/pi/goals.md"]);
  assert.match(p[1].why, /untracked/);
});

test("drift on clean tree is empty and reports a match", () => {
  assert.equal(drift("").length, 0);
  assert.match(report([]), /match/);
});

test("missing reports absent and empty core files", () => {
  const p = missing("d", (f) => !f.endsWith("heart.md"), (f) => (f.endsWith("goals.md") ? 0 : 5));
  assert.deepEqual(p.map((x) => x.why), ["missing", "empty"]);
});
