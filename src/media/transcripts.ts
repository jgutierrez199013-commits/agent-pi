/**
 * Transcripts kept whole, read in windows.
 *
 * "Ingest a video with no context loss" cannot mean "put the video in the
 * context window" — a twenty-minute talk is over 100,000 characters of
 * captions before you count a single frame, and a budget that admitted
 * all of it would leave no room to think about it.
 *
 * What it can mean, and what this does: **nothing is thrown away.** The
 * full de-rolled transcript is written to disk with its timing, keyed by
 * video id, and what reaches the model is a window of it. Any other part
 * can be asked for afterwards by timestamp, and the same file answers
 * weeks later without fetching the video again. The loss is in what is
 * *in view*, which is unavoidable; there is none in what is *kept*.
 *
 * Stored under the agent's data directory, never the repository: these
 * are working notes, sometimes large, and the agents commit to that tree.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Cue, cuesToText, cuesBetween, formatStamp, parseStamp } from "./vtt.ts";

export type Transcript = {
  id: string;
  url: string;
  title: string;
  fetchedAt: number;
  /** Seconds covered, from the last cue. */
  duration: number;
  cues: Cue[];
};

export function transcriptDir(home: string): string {
  return join(home, "transcripts");
}

/** The YouTube id, or a stable hash-ish fallback for anything else. */
export function videoId(url: string): string {
  const patterns = [
    /[?&]v=([A-Za-z0-9_-]{6,})/,
    /youtu\.be\/([A-Za-z0-9_-]{6,})/,
    /\/shorts\/([A-Za-z0-9_-]{6,})/,
    /\/embed\/([A-Za-z0-9_-]{6,})/,
  ];
  for (const re of patterns) {
    const m = url.match(re);
    if (m) return m[1]!;
  }
  // Not a YouTube URL: make something filename-safe and stable.
  return url.replace(/^https?:\/\//, "").replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60) || "unknown";
}

export function save(home: string, t: Transcript): string {
  const dir = transcriptDir(home);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${t.id}.json`);
  writeFileSync(path, JSON.stringify(t), "utf8");
  return path;
}

export function load(home: string, id: string): Transcript | null {
  const path = join(transcriptDir(home), `${id}.json`);
  if (!existsSync(path)) return null;
  try {
    const t = JSON.parse(readFileSync(path, "utf8")) as Transcript;
    return Array.isArray(t.cues) ? t : null;
  } catch {
    return null;
  }
}

export function known(home: string): string[] {
  const dir = transcriptDir(home);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(/\.json$/, ""))
    .sort();
}

export type Window = {
  text: string;
  from: number;
  to: number;
  /** Is there more after this window? */
  more: boolean;
  duration: number;
  /** What to say to get the next part. */
  next: string | null;
};

/**
 * A readable slice starting at `from`, up to `maxChars`. Cut on a cue
 * boundary rather than mid-sentence, and report where to resume.
 */
export function windowFrom(t: Transcript, fromSeconds: number, maxChars: number): Window {
  const after = t.cues.filter((c) => c.at >= fromSeconds);
  const taken: Cue[] = [];
  let size = 0;
  for (const c of after) {
    const cost = c.text.length + 1;
    if (taken.length && size + cost > maxChars) break;
    taken.push(c);
    size += cost;
  }
  const last = taken[taken.length - 1];
  const to = last ? last.at : fromSeconds;
  const more = after.length > taken.length;
  return {
    text: cuesToText(taken),
    from: taken[0]?.at ?? fromSeconds,
    to,
    more,
    duration: t.duration,
    next: more ? formatStamp(to + 1) : null,
  };
}

/** Accept "14:30", "1:14:30", or a bare number of seconds. */
export function asSeconds(value: string | number | undefined, fallback = 0): number {
  if (value === undefined || value === "") return fallback;
  if (typeof value === "number") return Number.isFinite(value) ? Math.max(0, value) : fallback;
  const stamped = parseStamp(value);
  if (stamped !== null) return stamped;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, n) : fallback;
}

/** Lines mentioning a term, with their timestamps, across the whole file. */
export function search(t: Transcript, term: string, limit = 12): { at: string; text: string }[] {
  const needle = term.toLowerCase();
  const out: { at: string; text: string }[] = [];
  for (const c of t.cues) {
    if (c.text.toLowerCase().includes(needle)) {
      out.push({ at: formatStamp(c.at), text: c.text });
      if (out.length >= limit) break;
    }
  }
  return out;
}

export { cuesBetween, formatStamp };
