/**
 * Append-only decision journal.
 *
 * This is the instrument, not a leash. An agent that keeps no record of
 * its own reasoning cannot be observed and — more to the point — cannot
 * improve, because it has nothing to learn from. The journal is plain
 * JSONL on local disk so it survives a corrupted database, and it is
 * never rewritten in place: entries are only appended.
 */
import { appendFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export type JournalKind =
  | "session"
  | "decision"
  | "tool"
  | "self_patch"
  | "self_test"
  | "self_ship"
  | "memory"
  | "shape"
  | "refusal"
  | "error";

export type Entry = {
  at: string;
  kind: JournalKind;
  what: string;
  detail?: unknown;
};

export class Journal {
  private readonly path: string;
  private ready = false;
  private broken = false;

  constructor(path: string) {
    this.path = path;
    // Deliberately no I/O here. The directory is created on first write:
    // a journal that throws (or blocks) while being constructed would take
    // the whole agent down with it, which is the opposite of its job.
  }

  private ensureDir(): boolean {
    if (this.ready) return true;
    if (this.broken) return false;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      this.ready = true;
      return true;
    } catch {
      // Give up permanently rather than retrying on every write.
      this.broken = true;
      return false;
    }
  }

  write(kind: JournalKind, what: string, detail?: unknown): void {
    if (!this.ensureDir()) return;
    const entry: Entry = { at: new Date().toISOString(), kind, what };
    if (detail !== undefined) entry.detail = detail;
    try {
      appendFileSync(this.path, JSON.stringify(entry) + "\n", "utf8");
    } catch {
      // The journal must never break the agent. A failed write is dropped.
      this.broken = true;
    }
  }

  tail(n = 50): Entry[] {
    if (!existsSync(this.path)) return [];
    try {
      const lines = readFileSync(this.path, "utf8").trim().split("\n").filter(Boolean);
      return lines
        .slice(-n)
        .map((l) => {
          try {
            return JSON.parse(l) as Entry;
          } catch {
            return null;
          }
        })
        .filter((e): e is Entry => e !== null);
    } catch {
      return [];
    }
  }
}
