import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../src/memory/store.ts";

test("recall is scoped to the soul that owns the memory", () => {
  const dir = mkdtempSync(join(tmpdir(), "soul-"));
  const file = join(dir, "m.db");
  const a = new MemoryStore(file, "pi");
  a.remember({ session: "s", kind: "user", body: "keel traced the recall noise in store.ts" });
  a.learn({ body: "recall noise comes from a shared database", kind: "lesson" });
  const b = new MemoryStore(file, "shelly");
  assert.equal(a.recall("recall noise").length, 2);
  assert.equal(b.recall("recall noise").length, 0);
  assert.equal(b.learn({ body: "recall noise comes from a shared database", kind: "lesson" }).created, true);
  assert.equal(b.recall("recall noise").length, 1);
  assert.equal(a.recall("recall noise").length, 2);
  a.close();
  b.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a database from before souls were tagged migrates to pi", () => {
  const dir = mkdtempSync(join(tmpdir(), "soul-"));
  const file = join(dir, "legacy.db");
  const old = new DatabaseSync(file);
  old.exec("create table episode (id integer primary key autoincrement, ts integer not null, session text, kind text not null, tool text, body text not null, importance real not null default 0.5, archived integer not null default 0)");
  old.exec("create table fact (id integer primary key autoincrement, ts integer not null, updated_at integer not null, hash text not null unique, body text not null, kind text not null, confidence real not null default 0.5, hits integer not null default 0, source_ids text not null default '[]')");
  old.exec("insert into episode (ts, kind, body) values (1, 'user', 'legacy row')");
  old.close();
  const m = new MemoryStore(file, "pi");
  const row = m.db.prepare("select soul from episode where body = 'legacy row'").get() as { soul: string };
  assert.equal(row.soul, "pi");
  m.close();
  rmSync(dir, { recursive: true, force: true });
});
