/**
 * Agent Pi — durable, expanding memory.
 *
 * Why this exists: Pi's context window is compacted as a session grows
 * (`session_before_compact` / `session_compact`). Compaction is where an
 * agent's history goes to die. This store is hooked to that event so the
 * context is harvested *before* it is discarded, which is what makes the
 * memory expanding rather than merely long.
 *
 * Zero npm dependencies on purpose: it uses `node:sqlite`, built into
 * Node 22.19+ (which Pi already requires). The usual choice,
 * better-sqlite3, needs a native toolchain on every machine Pi runs on.
 *
 * Three tiers:
 *   episode  — append-only raw record of what happened. Never deleted.
 *   fact     — distilled lessons/patterns, deduped by content hash.
 *   identity — the charter and self-model. Small, versioned.
 */
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type EpisodeKind = "user" | "assistant" | "tool" | "observation" | "decision";
export type FactKind = "lesson" | "preference" | "fact" | "pattern" | "failure";

export type Episode = {
  session: string | null;
  kind: EpisodeKind;
  tool?: string | null;
  body: string;
  /** 0..1. Omit to let the store infer it from signals. */
  importance?: number;
};

export type Fact = {
  body: string;
  kind: FactKind;
  confidence?: number;
  sourceIds?: number[];
};

export type Recalled = {
  ref: string;
  table: "episode" | "fact";
  id: number;
  kind: string;
  body: string;
  ts: number;
  score: number;
  relevance: number;
  recency: number;
  importance: number;
};

export type RecallOptions = {
  limit?: number;
  /** Days at which recency weight halves. */
  halfLifeDays?: number;
  /** Restrict to these kinds. */
  kinds?: string[];
  /** Exclude episodes, search distilled facts only. */
  factsOnly?: boolean;
};

const SCHEMA = `
create table if not exists episode (
  id          integer primary key autoincrement,
  ts          integer not null,
  session     text,
  kind        text    not null,
  tool        text,
  body        text    not null,
  importance  real    not null default 0.5,
  archived    integer not null default 0
);
create index if not exists episode_ts_idx on episode (ts desc);
create index if not exists episode_kind_idx on episode (kind, ts desc);

create table if not exists fact (
  id          integer primary key autoincrement,
  ts          integer not null,
  updated_at  integer not null,
  hash        text    not null unique,
  body        text    not null,
  kind        text    not null,
  confidence  real    not null default 0.5,
  hits        integer not null default 0,
  source_ids  text    not null default '[]'
);
create index if not exists fact_kind_idx on fact (kind);

create table if not exists identity (
  key        text primary key,
  body       text    not null,
  version    integer not null default 1,
  updated_at integer not null
);

create table if not exists meta (
  key   text primary key,
  value text not null
);

create virtual table if not exists mem_fts using fts5(
  body,
  kind,
  ref UNINDEXED,
  tokenize = 'porter unicode61'
);
`;

/** Signals that a memory is worth more than average. Failures and
 *  corrections are the highest-value records for self-improvement. */
function inferImportance(e: Episode): number {
  const b = e.body.toLowerCase();
  if (e.kind === "decision") return 0.8;
  if (/\b(failed|error|broke|regression|crashed|rolled back)\b/.test(b)) return 0.9;
  if (/\b(no,|actually|don't|do not|instead|wrong|stop doing|never)\b/.test(b)) return 0.85;
  if (/\b(always|prefer|from now on|remember)\b/.test(b)) return 0.8;
  if (e.kind === "user") return 0.65;
  if (e.kind === "tool") return 0.35;
  return 0.5;
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Text the harness itself generates and then captures as if it were
 * something that happened: the self-review prompt and the first-run
 * prompt. Stored, they match nearly every query about me and crowd out
 * real conclusions. They are kept (append-only) but archived on arrival,
 * so they never enter the recall index.
 */
export function isBoilerplate(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith("Self-review. This is your own loop") || t.startsWith("This is your first run. You have no name");
}

function hashBody(text: string): string {
  return createHash("sha256").update(normalize(text)).digest("hex").slice(0, 32);
}

/** FTS5 MATCH takes a query language; user text must be neutralized.
 *  Each word becomes a quoted term so punctuation can't inject syntax. */
function toMatchQuery(raw: string): string {
  const terms = raw
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length > 2 && t.length < 40);
  const unique = [...new Set(terms)].slice(0, 24);
  if (unique.length === 0) return "";
  return unique.map((t) => `"${t}"`).join(" OR ");
}

export class MemoryStore {
  readonly db: DatabaseSync;
  /** Whose memory this is. All souls share one file (the Mailbox lives in
   *  it too), so episodes and facts are tagged and recall is filtered. */
  readonly soul: string;

  constructor(path: string, soul: string = process.env.AGENT_PI_SOUL ?? "pi") {
    this.soul = soul;
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("pragma journal_mode = wal");
    this.db.exec("pragma synchronous = normal");
    this.db.exec("pragma foreign_keys = on");
    this.db.exec(SCHEMA);
    // Migration: rows from before souls were tagged all belong to "pi".
    for (const t of ["episode", "fact"]) {
      const cols = this.db.prepare(`pragma table_info(${t})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === "soul")) {
        this.db.exec(`alter table ${t} add column soul text not null default 'pi'`);
      }
    }
  }

  private indexFts(ref: string, body: string, kind: string): void {
    this.db.prepare("insert into mem_fts (body, kind, ref) values (?, ?, ?)").run(body, kind, ref);
  }

  private dropFts(ref: string): void {
    this.db.prepare("delete from mem_fts where ref = ?").run(ref);
  }

  /** Record something that happened. Append-only. */
  remember(e: Episode): number {
    const body = e.body.trim();
    if (!body) throw new Error("remember: body is empty");
    const importance = e.importance ?? inferImportance(e);
    const ts = Date.now();
    const boilerplate = isBoilerplate(body);

    // The same text captured twice in one session (message_end, then the
    // compaction harvest) is one memory, not two.
    if (!boilerplate) {
      const dup = this.db
        .prepare(
          "select id from episode where soul = ? and session is ? and kind = ? and body = ? and archived = 0 limit 1",
        )
        .get(this.soul, e.session ?? null, e.kind, body) as { id: number } | undefined;
      if (dup) return dup.id;
    }

    this.db.exec("begin");
    try {
      const res = this.db
        .prepare(
          "insert into episode (ts, session, kind, tool, body, importance, archived, soul) values (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(ts, e.session ?? null, e.kind, e.tool ?? null, body, importance, boilerplate ? 1 : 0, this.soul);
      const id = Number(res.lastInsertRowid);
      if (!boilerplate) this.indexFts(`episode:${id}`, body, e.kind);
      this.db.exec("commit");
      return id;
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }

  /** Store a distilled lesson. Deduped by normalized content hash;
   *  a repeat raises confidence instead of creating a second row. */
  learn(f: Fact): { id: number; created: boolean } {
    const body = f.body.trim();
    if (!body) throw new Error("learn: body is empty");
    // "pi" keeps the original hash so existing facts still dedupe.
    const hash = hashBody(this.soul === "pi" ? body : `${this.soul}\n${body}`);
    const now = Date.now();

    const existing = this.db.prepare("select id, confidence from fact where hash = ?").get(hash) as
      | { id: number; confidence: number }
      | undefined;

    if (existing) {
      const bumped = Math.min(1, existing.confidence + 0.1);
      this.db
        .prepare("update fact set confidence = ?, updated_at = ? where id = ?")
        .run(bumped, now, existing.id);
      return { id: existing.id, created: false };
    }

    this.db.exec("begin");
    try {
      const res = this.db
        .prepare(
          "insert into fact (ts, updated_at, hash, body, kind, confidence, source_ids, soul) values (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(now, now, hash, body, f.kind, f.confidence ?? 0.5, JSON.stringify(f.sourceIds ?? []), this.soul);
      const id = Number(res.lastInsertRowid);
      this.indexFts(`fact:${id}`, body, f.kind);
      this.db.exec("commit");
      return { id, created: true };
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }

  /**
   * Retrieve what is most likely to matter for this query.
   * Blends FTS5 bm25 relevance with recency, stored importance and
   * how useful a memory has proven before.
   */
  recall(query: string, opts: RecallOptions = {}): Recalled[] {
    const limit = opts.limit ?? 8;
    const halfLife = opts.halfLifeDays ?? 21;
    const match = toMatchQuery(query);
    if (!match) return [];

    const rows = this.db
      .prepare("select ref, body, kind, rank from mem_fts where mem_fts match ? order by rank limit ?")
      .all(match, Math.max(limit * 6, 40)) as { ref: string; body: string; kind: string; rank: number }[];
    if (rows.length === 0) return [];

    const now = Date.now();
    const scored: Recalled[] = [];
    let maxRel = 0;

    for (const row of rows) {
      const [table, idText] = row.ref.split(":");
      const id = Number(idText);
      if (table !== "episode" && table !== "fact") continue;
      if (opts.factsOnly && table !== "fact") continue;
      if (opts.kinds && !opts.kinds.includes(row.kind)) continue;

      let ts = 0;
      let importance = 0.5;
      let hits = 0;

      if (table === "episode") {
        const meta = this.db
          .prepare("select ts, importance, archived, soul from episode where id = ?")
          .get(id) as { ts: number; importance: number; archived: number; soul: string } | undefined;
        if (!meta || meta.archived || meta.soul !== this.soul) continue;
        ts = meta.ts;
        importance = meta.importance;
      } else {
        const meta = this.db
          .prepare("select ts, confidence, hits, soul from fact where id = ?")
          .get(id) as { ts: number; confidence: number; hits: number; soul: string } | undefined;
        if (!meta || meta.soul !== this.soul) continue;
        ts = meta.ts;
        importance = meta.confidence;
        hits = meta.hits;
      }

      // FTS5 rank is negative; more negative is a better match.
      const relevance = -row.rank;
      maxRel = Math.max(maxRel, relevance);
      const ageDays = (now - ts) / 86_400_000;
      const recency = Math.pow(0.5, ageDays / halfLife);
      const useful = hits / (hits + 10);
      // Distilled facts earn a small bias over raw episodes.
      const tierBias = table === "fact" ? 0.05 : 0;

      scored.push({
        ref: row.ref,
        table,
        id,
        kind: row.kind,
        body: row.body,
        ts,
        relevance,
        recency,
        importance,
        score: 0.25 * recency + 0.2 * importance + 0.1 * useful + tierBias,
      });
    }

    for (const s of scored) {
      const relN = maxRel > 0 ? s.relevance / maxRel : 0;
      s.score += 0.45 * relN;
    }

    scored.sort((a, b) => b.score - a.score);
    // One hit per distinct opening: near-copies of the same text (a prompt
    // and its echo, a message and its harvested twin) take one slot.
    const seen = new Set<string>();
    const unique = scored.filter((s) => {
      const key = normalize(s.body).slice(0, 160);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const top = unique.slice(0, limit);

    // Retrieval is itself a usefulness signal.
    for (const t of top) {
      if (t.table === "fact") this.db.prepare("update fact set hits = hits + 1 where id = ?").run(t.id);
    }
    return top;
  }

  identityGet(key: string): { body: string; version: number } | null {
    const row = this.db.prepare("select body, version from identity where key = ?").get(key) as
      | { body: string; version: number }
      | undefined;
    return row ?? null;
  }

  identitySet(key: string, body: string): number {
    const now = Date.now();
    const existing = this.identityGet(key);
    const version = (existing?.version ?? 0) + 1;
    this.db
      .prepare(
        "insert into identity (key, body, version, updated_at) values (?, ?, ?, ?) " +
          "on conflict(key) do update set body = excluded.body, version = excluded.version, updated_at = excluded.updated_at",
      )
      .run(key, body, version, now);
    return version;
  }

  /** Archive rather than delete: the record survives, it just stops
   *  competing for context space. Nothing in this store is unlinked. */
  archiveEpisode(id: number): boolean {
    const res = this.db.prepare("update episode set archived = 1 where id = ?").run(id);
    if (res.changes > 0) this.dropFts(`episode:${id}`);
    return res.changes > 0;
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare("select value from meta where key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        "insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value",
      )
      .run(key, value);
  }

  /** Episodes not yet folded into facts, oldest first. */
  unconsolidated(sinceId: number, limit = 200): { id: number; kind: string; body: string; ts: number }[] {
    return this.db
      .prepare("select id, kind, body, ts from episode where id > ? and archived = 0 and soul = ? order by id asc limit ?")
      .all(sinceId, this.soul, limit) as { id: number; kind: string; body: string; ts: number }[];
  }

  stats(): { episodes: number; facts: number; identities: number; archived: number; bytes: number } {
    const one = (sql: string): number => {
      const row = this.db.prepare(sql).get() as { n: number } | undefined;
      return row?.n ?? 0;
    };
    return {
      episodes: one("select count(*) as n from episode"),
      facts: one("select count(*) as n from fact"),
      identities: one("select count(*) as n from identity"),
      archived: one("select count(*) as n from episode where archived = 1"),
      bytes: one("select page_count * page_size as n from pragma_page_count(), pragma_page_size()"),
    };
  }

  close(): void {
    this.db.close();
  }
}
