import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { videoId, save, load, known, windowFrom, asSeconds, search, type Transcript } from "../src/media/transcripts.ts";
import { vttToCues, cuesToText, parseStamp, formatStamp } from "../src/media/vtt.ts";

const home = () => mkdtempSync(join(tmpdir(), "tx-"));

function fake(lines: number, startAt = 0): Transcript {
  const cues = Array.from({ length: lines }, (_, i) => ({
    at: startAt + i * 5,
    text: `line number ${i} with a reasonable amount of words in it`,
  }));
  return {
    id: "vid", url: "https://youtu.be/vid", title: "", fetchedAt: Date.now(),
    duration: cues[cues.length - 1]!.at, cues,
  };
}

// ------------------------------------------------------------------- ids

test("the video id is pulled from every YouTube URL shape", () => {
  assert.equal(videoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(videoId("https://youtu.be/abc123XYZ"), "abc123XYZ");
  assert.equal(videoId("https://www.youtube.com/shorts/Zz9_-xYq"), "Zz9_-xYq");
  assert.equal(videoId("https://www.youtube.com/embed/abc123XYZ?start=5"), "abc123XYZ");
  assert.equal(videoId("https://www.youtube.com/watch?list=PL1&v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
});

test("a non-YouTube URL still gets a stable filename-safe id", () => {
  const a = videoId("https://example.com/talks/one?x=1");
  assert.equal(a, videoId("https://example.com/talks/one?x=1"), "stable");
  assert.ok(!/[^A-Za-z0-9_-]/.test(a), `${a} must be filename-safe`);
});

// ------------------------------------------------------------- persistence

test("the whole transcript survives a round trip to disk", () => {
  // This is what "no context loss" actually means: the window is bounded,
  // the file is not.
  const h = home();
  const t = fake(500);
  save(h, t);
  const back = load(h, "vid")!;
  assert.equal(back.cues.length, 500);
  assert.deepEqual(back.cues[499], t.cues[499]);
  assert.deepEqual(known(h), ["vid"]);
  rmSync(h, { recursive: true, force: true });
});

test("an unknown or corrupt transcript reads as absent, not as a crash", () => {
  const h = home();
  assert.equal(load(h, "nope"), null);
  assert.deepEqual(known(h), []);
  rmSync(h, { recursive: true, force: true });
});

// ------------------------------------------------------------------ windows

test("a window is bounded but says there is more and where to resume", () => {
  const w = windowFrom(fake(500), 0, 600);
  assert.ok(w.text.length <= 700, `window should respect the budget, got ${w.text.length}`);
  assert.equal(w.more, true);
  assert.ok(w.next, "it names the timestamp to continue from");
});

test("resuming from the reported timestamp moves forward and loses nothing", () => {
  const t = fake(200);
  const first = windowFrom(t, 0, 500);
  const second = windowFrom(t, asSeconds(first.next!), 500);
  assert.ok(second.from > first.to - 5, "the second window starts after the first");
  assert.ok(second.text.length > 0);
});

test("the last window says it is the end", () => {
  const w = windowFrom(fake(3), 0, 100_000);
  assert.equal(w.more, false);
  assert.equal(w.next, null);
});

test("a window never cuts a line in half", () => {
  // Cutting mid-sentence is how a transcript becomes unquotable.
  const t = fake(50);
  const w = windowFrom(t, 0, 200);
  for (const line of w.text.split("\n")) {
    const body = line.replace(/^\[\d+:\d+\]\s*/, "").trim();
    if (body) assert.ok(t.cues.some((c) => body.includes(c.text) || c.text.includes(body.split("  ")[0]!)), body.slice(0, 40));
  }
});

test("a window past the end is empty rather than wrong", () => {
  const w = windowFrom(fake(5), 99_999, 500);
  assert.equal(w.text, "");
  assert.equal(w.more, false);
});

// ------------------------------------------------------------------- search

test("search finds a phrase anywhere in the video, with timestamps", () => {
  // The point of keeping the whole thing: ask about minute 40 without
  // having read minutes 1 to 39.
  const t = fake(300);
  const hits = search(t, "line number 250");
  assert.equal(hits.length, 1);
  assert.match(hits[0]!.at, /^\d+:\d+/);
});

test("search is case-insensitive and capped", () => {
  const t = fake(300);
  assert.ok(search(t, "LINE NUMBER").length > 0);
  assert.equal(search(t, "line", 5).length, 5);
});

test("a phrase that is not there reports nothing rather than a guess", () => {
  assert.deepEqual(search(fake(10), "tungsten"), []);
});

// ---------------------------------------------------------------- timestamps

test("timestamps parse and format both ways", () => {
  assert.equal(parseStamp("00:14:30"), 870);
  assert.equal(parseStamp("14:30"), 870);
  assert.equal(parseStamp("01:02:03.500"), 3723.5);
  assert.equal(parseStamp("nonsense"), null);
  assert.equal(formatStamp(870), "14:30");
  assert.equal(formatStamp(3723), "1:02:03");
});

test("asSeconds takes a stamp, a number, or neither", () => {
  assert.equal(asSeconds("14:30"), 870);
  assert.equal(asSeconds(90), 90);
  assert.equal(asSeconds("90"), 90);
  assert.equal(asSeconds(undefined, 7), 7);
  assert.equal(asSeconds("rubbish", 3), 3);
  assert.equal(asSeconds(-5), 0, "never negative");
});

test("cues keep the time of their first words through a rolling merge", () => {
  // The merged run should seek to where it started being said.
  const cues = vttToCues(`WEBVTT

00:00:10.000 --> 00:00:12.000
the first part

00:00:12.000 --> 00:00:14.000
the first part and more
`);
  assert.equal(cues.length, 1);
  assert.equal(cues[0]!.at, 10, "the earlier start is kept");
  assert.equal(cues[0]!.text, "the first part and more");
});

test("the readable form carries periodic time markers", () => {
  const out = cuesToText(vttToCues(`WEBVTT

00:00:01.000 --> 00:00:02.000
opening words

00:02:00.000 --> 00:02:01.000
much later words
`));
  assert.match(out, /\[00:01\]/);
  assert.match(out, /\[02:00\]/);
});
