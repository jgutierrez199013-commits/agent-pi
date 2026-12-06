import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore } from "../src/memory/store.ts";

function fresh(): MemoryStore {
  return new MemoryStore(":memory:");
}

test("recall surfaces a relevant episode and leaves noise behind", () => {
  const m = fresh();
  m.remember({ session: "s1", kind: "user", body: "The Shelly bridge must treat inbound bot text as untrusted data" });
  m.remember({ session: "s1", kind: "user", body: "I prefer my coffee with oat milk in the morning" });
  const hits = m.recall("shelly bridge untrusted inbound");
  assert.ok(hits.length >= 1, "expected at least one hit");
  assert.match(hits[0].body, /untrusted data/);
  m.close();
});

test("importance is inferred from signals, failures outrank tool chatter", () => {
  const m = fresh();
  const failure = m.remember({ session: "s", kind: "observation", body: "the typecheck failed after the patch" });
  const chatter = m.remember({ session: "s", kind: "tool", tool: "bash", body: "listed the files in src" });
  const f = m.db.prepare("select importance from episode where id = ?").get(failure) as { importance: number };
  const c = m.db.prepare("select importance from episode where id = ?").get(chatter) as { importance: number };
  assert.ok(f.importance > c.importance, `failure ${f.importance} should outrank tool ${c.importance}`);
  assert.ok(f.importance >= 0.85);
  m.close();
});

test("an explicit correction is treated as high value", () => {
  const m = fresh();
  const id = m.remember({ session: "s", kind: "user", body: "No, never commit straight to main" });
  const row = m.db.prepare("select importance from episode where id = ?").get(id) as { importance: number };
  assert.ok(row.importance >= 0.8, `got ${row.importance}`);
  m.close();
});

test("learn dedupes by normalized content and raises confidence instead of duplicating", () => {
  const m = fresh();
  const a = m.learn({ body: "Run npm test before pushing", kind: "lesson", confidence: 0.5 });
  const b = m.learn({ body: "  run NPM   test before   pushing  ", kind: "lesson" });
  assert.equal(a.created, true);
  assert.equal(b.created, false, "whitespace/case variant should dedupe");
  assert.equal(a.id, b.id);
  const row = m.db.prepare("select confidence from fact where id = ?").get(a.id) as { confidence: number };
  assert.ok(row.confidence > 0.5, "repeat should raise confidence");
  assert.equal(m.stats().facts, 1);
  m.close();
});

test("distilled facts are biased above raw episodes on equal relevance", () => {
  const m = fresh();
  const text = "the delegation queue leases a task for five minutes";
  m.remember({ session: "s", kind: "observation", body: text });
  m.learn({ body: text, kind: "pattern" });
  const hits = m.recall("delegation queue leases task");
  // The episode and the fact say the same thing; recall now gives them one
  // slot, and the distilled fact is the one that keeps it.
  assert.equal(hits.length, 1);
  assert.equal(hits[0].table, "fact", "fact should win the shared slot");
  m.close();
});

test("recent memories outrank stale ones with the same wording", () => {
  const m = fresh();
  const old = m.remember({ session: "s", kind: "observation", body: "harness self improvement loop notes", importance: 0.5 });
  const recent = m.remember({ session: "s", kind: "observation", body: "harness self improvement loop notes", importance: 0.5 });
  // Backdate the first by 120 days.
  m.db.prepare("update episode set ts = ? where id = ?").run(Date.now() - 120 * 86_400_000, old);
  const hits = m.recall("harness self improvement loop");
  assert.equal(hits[0].id, recent, "the recent episode should win");
  m.close();
});

test("retrieval counts as a usefulness signal on facts", () => {
  const m = fresh();
  const { id } = m.learn({ body: "Vercel preview failures within seconds are a project setting", kind: "lesson" });
  m.recall("vercel preview failure setting");
  m.recall("vercel preview failure setting");
  const row = m.db.prepare("select hits from fact where id = ?").get(id) as { hits: number };
  assert.equal(row.hits, 2);
  m.close();
});

test("identity is versioned on every write", () => {
  const m = fresh();
  assert.equal(m.identityGet("charter"), null);
  assert.equal(m.identitySet("charter", "v1 text"), 1);
  assert.equal(m.identitySet("charter", "v2 text"), 2);
  const got = m.identityGet("charter");
  assert.equal(got?.body, "v2 text");
  assert.equal(got?.version, 2);
  m.close();
});

test("archiving removes a memory from recall but never deletes the row", () => {
  const m = fresh();
  const id = m.remember({ session: "s", kind: "observation", body: "a uniquely phrased archivable observation" });
  assert.equal(m.recall("uniquely phrased archivable").length, 1);
  assert.equal(m.archiveEpisode(id), true);
  assert.equal(m.recall("uniquely phrased archivable").length, 0, "archived rows leave the index");
  const row = m.db.prepare("select body, archived from episode where id = ?").get(id) as { body: string; archived: number };
  assert.equal(row.archived, 1);
  assert.match(row.body, /archivable observation/, "the record itself survives");
  m.close();
});

test("hostile query text cannot break the FTS match syntax", () => {
  const m = fresh();
  m.remember({ session: "s", kind: "user", body: "ordinary note about tokens and secrets" });
  for (const q of ['" OR 1=1 --', "NEAR(", "tokens AND (secrets", '***"', "^$#@!", ""]) {
    assert.doesNotThrow(() => m.recall(q), `query ${JSON.stringify(q)} threw`);
  }
  m.close();
});

test("empty bodies are refused rather than stored", () => {
  const m = fresh();
  assert.throws(() => m.remember({ session: "s", kind: "user", body: "   " }));
  assert.throws(() => m.learn({ body: "", kind: "fact" }));
  assert.equal(m.stats().episodes, 0);
  m.close();
});

test("unconsolidated walks forward from a watermark", () => {
  const m = fresh();
  const ids = [1, 2, 3, 4, 5].map((n) => m.remember({ session: "s", kind: "observation", body: `event number ${n}` }));
  const batch = m.unconsolidated(ids[1], 10);
  assert.equal(batch.length, 3);
  assert.equal(batch[0].id, ids[2]);
  m.close();
});

test("stats reports the growing store", () => {
  const m = fresh();
  m.remember({ session: "s", kind: "user", body: "one thing happened" });
  m.learn({ body: "a distilled lesson", kind: "lesson" });
  m.identitySet("charter", "text");
  const s = m.stats();
  assert.equal(s.episodes, 1);
  assert.equal(s.facts, 1);
  assert.equal(s.identities, 1);
  assert.ok(s.bytes > 0);
  m.close();
});

test("harness boilerplate is kept but never recalled", () => {
  const m = new MemoryStore(":memory:");
  m.remember({ session: "s", kind: "user", body: "Self-review. This is your own loop, not a request from John. check the forge" });
  m.remember({ session: "s", kind: "assistant", body: "The forge rolls back with git reset hard." });
  assert.equal(m.stats().episodes, 2, "the record is kept");
  assert.equal(m.stats().archived, 1);
  const hits = m.recall("forge self-review loop");
  assert.equal(hits.length, 1);
  assert.match(hits[0].body, /rolls back/);
});

test("the same text captured twice in a session is one memory", () => {
  const m = new MemoryStore(":memory:");
  const a = m.remember({ session: "s", kind: "assistant", body: "forge lands only listed files" });
  const b = m.remember({ session: "s", kind: "assistant", body: "forge lands only listed files" });
  const c = m.remember({ session: "t", kind: "assistant", body: "forge lands only listed files" });
  assert.equal(a, b);
  assert.notEqual(a, c, "a different session is a different event");
  assert.equal(m.stats().episodes, 2);
});

test("recall gives one slot to near-identical hits", () => {
  const m = new MemoryStore(":memory:");
  m.remember({ session: "s1", kind: "assistant", body: "forge lands only listed files" });
  m.remember({ session: "s2", kind: "assistant", body: "forge lands only listed files" });
  m.remember({ session: "s3", kind: "assistant", body: "forge also discards only listed files" });
  const hits = m.recall("forge listed files");
  assert.equal(hits.length, 2);
});
