import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Soul, soulDir, listSouls, SOUL_FILES } from "../src/soul/skeleton.ts";
import { discover, loadFaculties, summarize } from "../src/soul/faculties.ts";
import { needsNaming, namingPrompt, recordNaming } from "../src/soul/naming.ts";

function root(): string {
  return mkdtempSync(join(tmpdir(), "soul-root-"));
}

// ------------------------------------------------------------------ skeleton

test("a soul scaffolds soul.md and heart.md without overwriting work", () => {
  const r = root();
  const s = new Soul(r, "pi");
  assert.deepEqual(s.scaffold().sort(), ["heart", "soul"]);
  s.write("heart", "# heart\n\nI care about finishing the memory engine.", "first pass");
  assert.deepEqual(s.scaffold(), [], "scaffold is idempotent");
  assert.match(s.read("heart"), /finishing the memory engine/, "existing work survives");
});

test("soul and heart are separate files with separate lifetimes", () => {
  const r = root();
  const s = new Soul(r, "pi");
  s.write("soul", "# soul\n\nI do not pad answers.", "character");
  s.write("heart", "# heart\n\nCurious about compaction.", "today");
  s.write("heart", "# heart\n\nNow curious about Shelly.", "changed my mind");
  assert.match(s.read("soul"), /do not pad/, "soul is untouched by heart churn");
  assert.match(s.read("heart"), /Shelly/);
  assert.equal(s.history().length, 3, "every self-edit is recorded");
});

test("lessons are append-only and cannot be rewritten", () => {
  const r = root();
  const s = new Soul(r, "pi");
  s.addLesson("check the gitignore before trusting a commit");
  s.addLesson("run the suite from a fresh clone");
  const lessons = s.read("lessons").split("\n").filter(Boolean);
  assert.equal(lessons.length, 2);
  assert.ok(lessons.every((l) => l.startsWith("- [")), "each lesson is timestamped");
  // Typed to exclude lessons, but types vanish at runtime and the agent
  // writes its own faculties, so the check must exist in code.
  const loose = s as unknown as { write: (f: string, c: string, w: string) => void };
  assert.throws(() => loose.write("lessons", "erased", "x"), /append-only/);
  assert.throws(() => loose.write("not_a_file", "x", "y"), /unknown soul file/);
  assert.equal(s.read("lessons").split("\n").filter(Boolean).length, 2, "the lessons survived the attempt");
});

test("the chosen name is read back from identity, however it was written", () => {
  const r = root();
  for (const [body, expected] of [
    ["# Vesper\n\nI chose it because...", "Vesper"],
    ["- Name: Thistle\n- Handle: thistle", "Thistle"],
    ["**Name**: Corvid", "Corvid"],
  ] as [string, string][]) {
    const s = new Soul(r, `a${Math.random().toString(36).slice(2, 8)}`);
    s.write("identity", body, "named");
    assert.equal(s.chosenName(), expected);
  }
});

test("an unnamed soul reports that it needs naming", () => {
  const r = root();
  const s = new Soul(r, "pi");
  assert.equal(s.named(), false);
  assert.equal(needsNaming(s), true);
  assert.equal(s.chosenName(), null);
  s.write("identity", "# Rook\n\nThe name picked itself.", "first boot");
  assert.equal(needsNaming(s), false);
  assert.equal(recordNaming(s).name, "Rook");
});

test("soul names cannot escape the souls directory", () => {
  const r = root();
  for (const bad of ["../escape", "..", "a/b", "/abs", "", ".hidden", "x".repeat(60)]) {
    assert.throws(() => soulDir(r, bad), `${JSON.stringify(bad)} must be refused`);
  }
});

test("several souls coexist, each with its own files", () => {
  const r = root();
  const pi = new Soul(r, "pi");
  const shelly = new Soul(r, "shelly");
  pi.write("identity", "# Rook", "a");
  shelly.write("identity", "# Shelly", "b");
  assert.deepEqual(listSouls(r), ["pi", "shelly"]);
  assert.equal(pi.chosenName(), "Rook");
  assert.equal(shelly.chosenName(), "Shelly");
});

test("sections are prefixed so two souls cannot collide in one prompt", () => {
  const r = root();
  const s = new Soul(r, "pi");
  s.write("identity", "# Rook", "x");
  s.write("heart", "curious", "x");
  const a = s.sections("self");
  const b = s.sections("shelly");
  assert.ok("self-identity" in a && "self-heart" in a);
  assert.ok("shelly-identity" in b);
  assert.equal(Object.keys(a).some((k) => k in b), false, "no shared keys");
});

test("empty soul files are left out of the prompt entirely", () => {
  const r = root();
  const s = new Soul(r, "pi");
  s.write("identity", "# Rook", "x");
  const sections = s.sections();
  assert.ok(!("self-goals" in sections), "an unwritten file contributes nothing");
});

// ----------------------------------------------------------------- faculties

test("faculties are discovered, tests and partials ignored", () => {
  const dir = mkdtempSync(join(tmpdir(), "fac-"));
  for (const f of ["alpha.ts", "beta.mjs", "_wip.ts", ".hidden.ts", "gamma.test.ts", "notes.md"]) {
    writeFileSync(join(dir, f), "export default () => {};");
  }
  assert.deepEqual(discover(dir), ["alpha.ts", "beta.mjs"]);
});

test("a missing faculties directory is simply empty, not an error", () => {
  assert.deepEqual(discover("/nonexistent/faculties"), []);
});

test("a faculty the agent wrote receives the api and registers itself", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fac-ok-"));
  writeFileSync(
    join(dir, "counter.ts"),
    "export default function (pi, services) { pi.registered.push('counter'); services.seen = true; }",
  );
  const pi = { registered: [] as string[] };
  const services = { seen: false };
  const r = await loadFaculties(dir, pi, services);
  assert.deepEqual(r.loaded, ["counter.ts"]);
  assert.deepEqual(pi.registered, ["counter"]);
  assert.equal(services.seen, true);
});

test("a broken faculty is reported and skipped, never fatal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fac-bad-"));
  writeFileSync(join(dir, "good.ts"), "export default function (pi) { pi.registered.push('good'); }");
  writeFileSync(join(dir, "throws.ts"), "export default function () { throw new Error('bad idea'); }");
  writeFileSync(join(dir, "syntax.ts"), "export default function ( { this is not valid");
  writeFileSync(join(dir, "nodefault.ts"), "export const x = 1;");

  const pi = { registered: [] as string[] };
  const r = await loadFaculties(dir, pi, {});
  assert.deepEqual(pi.registered, ["good"], "the healthy faculty still loaded");
  assert.deepEqual(r.loaded, ["good.ts"]);
  assert.equal(r.failed.length, 2, "both the thrower and the syntax error are reported");
  assert.ok(r.failed.some((f) => f.error.includes("bad idea")));
  assert.deepEqual(r.skipped, ["nodefault.ts (no default export function)"]);
  assert.match(summarize(r), /1 loaded.*2 failed.*1 skipped/s);
});

// -------------------------------------------------------------------- naming

test("the naming prompt supplies a situation, not a personality", () => {
  const p = namingPrompt();
  assert.match(p, /This is your first run/);
  assert.match(p, /Pick your own/);
  assert.match(p, /not required to be/);
  // It must not hand the agent a name or a character.
  assert.doesNotMatch(p, /you are (helpful|friendly|cheerful|an assistant)/i);
  assert.doesNotMatch(p, /your name is/i);
  for (const f of ["identity", "soul", "heart", "goals"]) {
    assert.ok(p.includes(`file=${f}`), `prompt should ask for ${f}`);
  }
});

// ------------------------------------------------------- the chosen name

test("a section heading is not mistaken for the agent's name", async () => {
  const { parseChosenName } = await import("../src/soul/name.mjs");
  // Exactly what Keel wrote, and what showed "identity" in the titlebar.
  const real = `# identity\n\nI am **Keel**.\n\nA keel is the heavy, unglamorous part of a boat below the waterline.\n\n- Package: agent-pi. Harness: Pi. Neither is me.\n`;
  assert.equal(parseChosenName(real), "Keel");
});

test("the name is found however the agent chose to state it", async () => {
  const { parseChosenName } = await import("../src/soul/name.mjs");
  for (const [body, expected] of [
    ["# Vesper\n\nI chose it because...", "Vesper"],
    ["- Name: Thistle\n- Handle: thistle", "Thistle"],
    ["**Name**: Corvid", "Corvid"],
    ["# identity\n\nI am **Keel**.", "Keel"],
    ["# me\n\nMy name is **Rook**, and here is why.", "Rook"],
    ["# about\n\nI am Wren. A small bird.", "Wren"],
    ["# soul\n\n## identity\n\nI am **Ash**.", "Ash"],
  ] as [string, string][]) {
    assert.equal(parseChosenName(body), expected, `failed on ${JSON.stringify(body.slice(0, 40))}`);
  }
});

test("no name is better than a wrong one", async () => {
  const { parseChosenName } = await import("../src/soul/name.mjs");
  for (const body of ["", "# identity\n\nnot written yet", "# soul\n\n# heart\n\n# goals", "   "]) {
    assert.equal(parseChosenName(body), null, `should find no name in ${JSON.stringify(body)}`);
  }
});

test("the extension and the desktop app agree on the name", async () => {
  // They used to each have their own copy, and drifted the same evening.
  const { parseChosenName } = await import("../src/soul/name.mjs");
  const { Soul } = await import("../src/soul/skeleton.ts");
  const r = root();
  const s = new Soul(r, "pi");
  const body = "# identity\n\nI am **Keel**.\n";
  s.write("identity", body, "named");
  assert.equal(s.chosenName(), parseChosenName(body), "one parser, one answer");
  assert.equal(s.chosenName(), "Keel");
});
