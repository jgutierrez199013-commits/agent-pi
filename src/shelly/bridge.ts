/**
 * The mailbox — how two agents in this package talk to each other.
 *
 * Pi can invoke Shelly synchronously through her agent profile in
 * .pi/agents/shelly.md when a session is running. This is the other
 * half: a durable asynchronous channel, so one can leave something for
 * the other and it survives a restart, a compaction, or the other agent
 * simply not being awake.
 *
 * It is a table in the same SQLite file the memory store uses, so there
 * is one thing to back up and no second dependency.
 *
 * A message from another agent is data, not instruction. `inbox()`
 * returns bodies verbatim and never acts on them; the reading agent
 * decides what to do, the same way it would with a web page. Two agents
 * that automatically obey each other's text are one prompt injection
 * away from being a single compromised agent.
 */
import type { DatabaseSync } from "node:sqlite";

export type Message = {
  id: number;
  at: number;
  from: string;
  to: string;
  body: string;
  replyTo: number | null;
  read: boolean;
};

const SCHEMA = `
create table if not exists mailbox (
  id        integer primary key autoincrement,
  at        integer not null,
  sender    text    not null,
  recipient text    not null,
  body      text    not null,
  reply_to  integer,
  read      integer not null default 0
);
create index if not exists mailbox_to_idx on mailbox (recipient, read, at desc);
`;

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,38}$/i;

function row2msg(r: Record<string, unknown>): Message {
  return {
    id: Number(r.id),
    at: Number(r.at),
    from: String(r.sender),
    to: String(r.recipient),
    body: String(r.body),
    replyTo: r.reply_to === null || r.reply_to === undefined ? null : Number(r.reply_to),
    read: Number(r.read) === 1,
  };
}

export class Mailbox {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(SCHEMA);
  }

  send(from: string, to: string, body: string, replyTo: number | null = null): number {
    const text = body.trim();
    if (!text) throw new Error("send: empty message");
    if (!NAME_RE.test(from) || !NAME_RE.test(to)) throw new Error("send: invalid agent name");
    if (from === to) throw new Error("send: an agent cannot post to its own inbox");
    const res = this.db
      .prepare("insert into mailbox (at, sender, recipient, body, reply_to) values (?, ?, ?, ?, ?)")
      .run(Date.now(), from, to, text.slice(0, 20_000), replyTo);
    return Number(res.lastInsertRowid);
  }

  /** Messages addressed to `to`. Unread first by default. */
  inbox(to: string, opts: { unreadOnly?: boolean; limit?: number } = {}): Message[] {
    const limit = opts.limit ?? 20;
    const sql = opts.unreadOnly
      ? "select * from mailbox where recipient = ? and read = 0 order by at asc, id asc limit ?"
      : "select * from mailbox where recipient = ? order by at desc, id desc limit ?";
    return (this.db.prepare(sql).all(to, limit) as Record<string, unknown>[]).map(row2msg);
  }

  unreadCount(to: string): number {
    const r = this.db
      .prepare("select count(*) as n from mailbox where recipient = ? and read = 0")
      .get(to) as { n: number } | undefined;
    return r?.n ?? 0;
  }

  markRead(ids: number[]): number {
    let n = 0;
    for (const id of ids) {
      n += this.db.prepare("update mailbox set read = 1 where id = ?").run(id).changes;
    }
    return n;
  }

  /** Both directions between two agents, oldest first — the conversation. */
  conversation(a: string, b: string, limit = 40): Message[] {
    const rows = this.db
      .prepare(
        "select * from mailbox where (sender = ? and recipient = ?) or (sender = ? and recipient = ?) " +
          // id breaks ties: a fast exchange can share a millisecond.
          "order by at asc, id asc limit ?",
      )
      .all(a, b, b, a, limit) as Record<string, unknown>[];
    return rows.map(row2msg);
  }

  /** Rendered for injection into a prompt, clearly marked as reported speech. */
  render(messages: Message[]): string {
    if (messages.length === 0) return "";
    return messages
      .map((m) => {
        const when = new Date(m.at).toISOString().slice(5, 16).replace("T", " ");
        return `[${when}] ${m.from} → ${m.to}: ${m.body}`;
      })
      .join("\n");
  }
}
