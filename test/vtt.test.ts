import { test } from "node:test";
import assert from "node:assert/strict";
import { vttToText, vttStats } from "../src/media/vtt.ts";

// A real YouTube auto-caption shape: a header, cue settings on the timing
// line, per-word inline timings, and the rolling repeat.
const AUTO = `WEBVTT
Kind: captions
Language: en

00:00:00.030 --> 00:00:03.780 align:start position:0%
 so<00:00:00.780><c> the</c><00:00:01.020><c> first</c><00:00:01.410><c> thing</c>

00:00:03.780 --> 00:00:03.790 align:start position:0%
so the first thing

00:00:03.790 --> 00:00:07.109 align:start position:0%
so the first thing<00:00:04.290><c> I</c><00:00:04.530><c> want</c><00:00:04.800><c> to</c>

00:00:07.109 --> 00:00:09.500 align:start position:0%
cover is the memory engine
`;

test("captions become plain prose", () => {
  assert.equal(vttToText(AUTO), "so the first thing I want to cover is the memory engine");
});

test("the rolling repeat is collapsed, not repeated four times", () => {
  // This is the whole point: raw, "so the first thing" appears three times.
  const out = vttToText(AUTO);
  assert.equal(out.match(/so the first thing/g)?.length, 1);
});

test("timestamps, cue numbers and the header are gone", () => {
  const out = vttToText(AUTO);
  for (const artefact of ["WEBVTT", "Kind:", "Language:", "-->", "align:start", "00:00"]) {
    assert.ok(!out.includes(artefact), `${artefact} survived`);
  }
  assert.ok(!out.includes("<"), "inline tags survived");
});

test("numbered SRT-style cues are handled too", () => {
  const srt = `WEBVTT

1
00:00:01.000 --> 00:00:02.000
hello there

2
00:00:02.000 --> 00:00:03.000
general kenobi
`;
  assert.equal(vttToText(srt), "hello there general kenobi");
});

test("HTML escapes are decoded, since captions arrive escaped", () => {
  const vtt = `WEBVTT

00:00:01.000 --> 00:00:02.000
cats &amp; dogs aren&#39;t &quot;friends&quot;
`;
  assert.equal(vttToText(vtt), `cats & dogs aren't "friends"`);
});

test("a shorter repeat after a longer line is dropped", () => {
  const vtt = `WEBVTT

00:00:01.000 --> 00:00:02.000
the full sentence here

00:00:02.000 --> 00:00:03.000
the full sentence
`;
  assert.equal(vttToText(vtt), "the full sentence here");
});

test("NOTE and STYLE blocks are skipped", () => {
  const vtt = `WEBVTT

NOTE this is a comment

STYLE
::cue { color: peachpuff }

00:00:01.000 --> 00:00:02.000
actual words
`;
  assert.match(vttToText(vtt), /actual words/);
  assert.ok(!vttToText(vtt).includes("comment"));
});

test("empty or markup-only input yields an empty string, not a crash", () => {
  assert.equal(vttToText(""), "");
  assert.equal(vttToText("WEBVTT\n\n"), "");
  assert.equal(vttToText("00:00:01.000 --> 00:00:02.000\n<c></c>\n"), "");
});

test("distinct lines that merely share a word are both kept", () => {
  const vtt = `WEBVTT

00:00:01.000 --> 00:00:02.000
the memory engine

00:00:02.000 --> 00:00:03.000
the forge
`;
  assert.equal(vttToText(vtt), "the memory engine the forge");
});

test("the saving is measured, because it decides whether it fits the budget", () => {
  const text = vttToText(AUTO);
  const s = vttStats(AUTO, text);
  assert.equal(s.textChars, text.length);
  assert.ok(s.savedPct > 60, `auto-captions should collapse a lot, got ${s.savedPct}%`);
});

test("stats on empty input do not divide by zero", () => {
  assert.equal(vttStats("", "").savedPct, 0);
});
