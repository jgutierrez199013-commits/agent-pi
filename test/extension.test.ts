import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { globSync } from "node:fs";

/**
 * The extension and the faculties cannot be imported here: they need Pi's
 * own packages, which are peer dependencies supplied by the host
 * installation. So nothing in the suite ever loaded pi/index.ts, and a
 * duplicate import sailed past 270 green tests into a startup crash —
 * `summarize` is exported by both soul/faculties.ts and journal/spend.ts,
 * and importing both shadowed the first.
 *
 * This checks the one class of error that costs a startup and that a
 * growing src/ makes likely: two modules exporting the same plain name.
 */

const FILES = ["pi/index.ts", ...globSync("pi/faculties/*.ts")].filter((f) => !f.endsWith(".test.ts"));

/** Every identifier a file binds at the top level via import. */
function importBindings(src: string): { name: string; from: string }[] {
  const out: { name: string; from: string }[] = [];
  for (const m of src.matchAll(/import\s*(?:type\s+)?\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
    for (const raw of m[1]!.split(",")) {
      const cleaned = raw.trim().replace(/^type\s+/, "");
      if (!cleaned) continue;
      const name = cleaned.includes(" as ") ? cleaned.split(" as ").pop()!.trim() : cleaned;
      out.push({ name, from: m[2]! });
    }
  }
  for (const m of src.matchAll(/import\s+(?:\*\s+as\s+)?(\w+)\s*(?:,|\s+from)/g)) {
    out.push({ name: m[1]!, from: "default/namespace" });
  }
  return out;
}

test("no file in the extension tree imports the same name twice", () => {
  for (const file of FILES) {
    const seen = new Map<string, string>();
    for (const { name, from } of importBindings(readFileSync(file, "utf8"))) {
      const prior = seen.get(name);
      assert.equal(
        prior,
        undefined,
        `${file} binds "${name}" from both ${prior} and ${from} — alias one of them, ` +
          `or Pi refuses to load the extension at startup`,
      );
      seen.set(name, from);
    }
  }
});

test("the files this guards actually exist, so the test cannot pass by finding nothing", () => {
  assert.ok(FILES.includes("pi/index.ts"));
  assert.ok(FILES.length >= 3, `expected the extension and its faculties, found ${FILES.join(", ")}`);
  for (const f of FILES) assert.ok(readFileSync(f, "utf8").length > 100, f);
});

test("every faculty exports a default function, which is what the loader calls", () => {
  for (const f of FILES.filter((x) => x.startsWith("pi/faculties/"))) {
    assert.match(readFileSync(f, "utf8"), /export default function/, f);
  }
});
