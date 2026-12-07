/**
 * WebVTT captions to readable text.
 *
 * YouTube's auto-captions are the worst case for a context window, and
 * not only because of the timestamps. They *roll*: each cue repeats the
 * previous cue's words and adds a few, so the same sentence arrives three
 * or four times, and every word carries an inline `<00:00:04.290><c>`
 * tag. Raw, a 20-minute talk is well over 100,000 characters, most of it
 * the same words again.
 *
 * Stripped and de-rolled it is usually a quarter of that, which is the
 * difference between a readable transcript and a budget truncated 90
 * seconds into the video.
 */

/** A cue's text with timing artefacts removed. Empty when it was all markup. */
function cleanLine(raw: string): string {
  return raw
    // Inline per-word timings and <c> colour spans.
    .replace(/<[^>]*>/g, "")
    // &nbsp; and friends arrive HTML-escaped.
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim();
}

const TIMING_LINE = /-->/;
const SKIP_LINE = /^(WEBVTT|Kind:|Language:|NOTE|STYLE|REGION)/i;
/** A bare cue number on its own line. */
const BARE_NUMBER = /^\d+$/;

export function vttToText(vtt: string): string {
  const kept: string[] = [];

  for (const rawLine of vtt.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (TIMING_LINE.test(line)) continue;
    if (SKIP_LINE.test(line)) continue;
    if (BARE_NUMBER.test(line)) continue;

    const text = cleanLine(line);
    if (!text) continue;

    const last = kept[kept.length - 1];
    if (last === undefined) {
      kept.push(text);
      continue;
    }
    // The rolling-caption case, in three shapes.
    if (text === last) continue;
    if (text.startsWith(last)) {
      // This cue is the previous one plus new words: keep the longer.
      kept[kept.length - 1] = text;
      continue;
    }
    if (last.startsWith(text)) continue; // a shorter repeat of what we have
    kept.push(text);
  }

  return kept.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * How much was redundant, for reporting. A transcript that collapsed by
 * 70% is normal for auto-captions and worth saying out loud, because it
 * is the difference between fitting in the budget and not.
 */
export function vttStats(vtt: string, text: string): { rawChars: number; textChars: number; savedPct: number } {
  const rawChars = vtt.length;
  const textChars = text.length;
  const savedPct = rawChars > 0 ? Math.round(((rawChars - textChars) / rawChars) * 100) : 0;
  return { rawChars, textChars, savedPct };
}


// ---------------------------------------------------------------- with time

/**
 * The same conversion, but keeping when each line was said.
 *
 * A transcript stripped of time is readable once and then useless: you
 * cannot go back to "what did they say around 14:30", and you cannot cite
 * a moment. Since the whole track is kept on disk anyway, keeping the
 * timing costs almost nothing and is what makes a long video revisitable
 * instead of merely summarised.
 */
export type Cue = { at: number; text: string };

/** "00:01:02.500" or "01:02.500" to seconds. */
export function parseStamp(raw: string): number | null {
  const m = raw.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (!m) return null;
  const [, h, min, sec, frac] = m;
  return (
    Number(h ?? 0) * 3600 + Number(min) * 60 + Number(sec) + (frac ? Number(frac.padEnd(3, "0")) / 1000 : 0)
  );
}

export function formatStamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Cues with their start time, de-rolled the same way as vttToText.
 * The timestamp kept for a merged run is the time of its first words,
 * which is where you would seek to.
 */
export function vttToCues(vtt: string): Cue[] {
  const out: Cue[] = [];
  let pending: number | null = null;

  for (const rawLine of vtt.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (TIMING_LINE.test(line)) {
      pending = parseStamp(line.split("-->")[0]!.trim());
      continue;
    }
    if (SKIP_LINE.test(line) || BARE_NUMBER.test(line)) continue;

    const text = cleanLine(line);
    if (!text) continue;

    const last = out[out.length - 1];
    if (last) {
      if (text === last.text) continue;
      if (text.startsWith(last.text)) {
        // Same run, more words: extend it but keep the earlier start.
        last.text = text;
        continue;
      }
      if (last.text.startsWith(text)) continue;
    }
    out.push({ at: pending ?? (last ? last.at : 0), text });
  }
  return out;
}

/** A readable transcript with a time marker every `everySeconds`. */
export function cuesToText(cues: Cue[], everySeconds = 30): string {
  const parts: string[] = [];
  let nextMark = 0;
  for (const c of cues) {
    if (c.at >= nextMark) {
      parts.push(`\n[${formatStamp(c.at)}] `);
      nextMark = c.at + everySeconds;
    }
    parts.push(c.text, " ");
  }
  return parts.join("").replace(/[ \t]+/g, " ").trim();
}

/** The cues covering a window, for going back to a moment. */
export function cuesBetween(cues: Cue[], fromSeconds: number, toSeconds: number): Cue[] {
  return cues.filter((c) => c.at >= fromSeconds && c.at <= toSeconds);
}
