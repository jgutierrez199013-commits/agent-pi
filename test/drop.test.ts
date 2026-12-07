import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  kindOf, needsFor, looksBinary, renderListing, safeName, type Entry,
} from "../src/media/drop.ts";

// ------------------------------------------------------------------- kinds

test("the formats John is likely to drop are recognised", () => {
  assert.equal(kindOf("screenshot.png"), "image");
  assert.equal(kindOf("photo.JPG"), "image");
  assert.equal(kindOf("notes.md"), "text");
  assert.equal(kindOf("data.csv"), "text");
  assert.equal(kindOf("script.ps1"), "text");
  assert.equal(kindOf("contract.pdf"), "pdf");
  assert.equal(kindOf("clip.mp4"), "video");
  assert.equal(kindOf("voice.m4a"), "audio");
  assert.equal(kindOf("bundle.zip"), "archive");
  assert.equal(kindOf("mystery.qqq"), "other");
});

test("an extensionless file is treated as text, which is usually right", () => {
  assert.equal(kindOf("Makefile"), "text");
  assert.equal(kindOf("LICENSE"), "text");
});

test("captions dropped as files are text, not video", () => {
  assert.equal(kindOf("talk.vtt"), "text");
  assert.equal(kindOf("talk.srt"), "text");
});

// -------------------------------------------------------------- what it needs

test("directly readable kinds say so by returning nothing", () => {
  assert.equal(needsFor("image"), null);
  assert.equal(needsFor("text"), null);
});

test("every other kind explains itself instead of just failing", () => {
  // "I can't read this" with no reason is the least useful thing an
  // agent can report.
  for (const kind of ["pdf", "video", "audio", "archive", "other"] as const) {
    const need = needsFor(kind);
    assert.ok(need && need.length > 30, `${kind} should explain what it needs`);
  }
  assert.match(needsFor("video")!, /ffmpeg/);
  assert.match(needsFor("audio")!, /nothing here does that locally/);
  assert.match(needsFor("archive")!, /its own decision/);
});

// ------------------------------------------------------------------ binary

test("binary wearing a text extension is caught before it floods the context", () => {
  assert.equal(looksBinary(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01])), true);
  assert.equal(looksBinary(Buffer.from("plain text, no nulls here", "utf8")), false);
  assert.equal(looksBinary(Buffer.alloc(0)), false);
});

test("a NUL late in a long head is still found", () => {
  const b = Buffer.alloc(7000, 0x41);
  b[6999] = 0;
  assert.equal(looksBinary(b), true);
});

// ------------------------------------------------------------------ safety

test("a dropped name cannot climb out of the folder", () => {
  // The name comes from the model, which may have read it off a web page.
  for (const bad of ["../secrets", "..\\secrets", "sub/dir.png", "a\0b", "..", "."]) {
    assert.equal(safeName(bad), null, bad);
  }
  assert.equal(safeName("holiday photo (2).png"), "holiday photo (2).png");
});

// ----------------------------------------------------------------- listing

test("an empty folder tells him what it is for rather than just saying empty", () => {
  const out = renderListing([], "C:\\...\\drop");
  assert.match(out, /Nothing in the drop folder/);
  assert.match(out, /John puts files there/);
  assert.match(out, /material to work on/);
});

test("a listing names the kind and what each file needs", () => {
  const entries: Entry[] = [
    { name: "a.png", kind: "image", bytes: 2048, modified: 1 },
    { name: "b.mp4", kind: "video", bytes: 5 * 1_048_576, modified: 2 },
  ];
  const out = renderListing(entries, "d");
  assert.match(out, /a\.png/);
  assert.match(out, /image, 2KB/);
  assert.match(out, /5\.0MB/);
  assert.match(out, /ffmpeg/, "the video says what it needs");
  assert.match(out, /drop_done/, "and how to clear it");
});

// --------------------------------------------------------------- gitignored

test("the drop folder is gitignored, because the repository is public", () => {
  // He will put his own material in here. A public repo plus an
  // un-ignored inbox is one commit away from a leak.
  const ignored = execFileSync("git", ["check-ignore", "drop/whatever-he-drops.png"], {
    encoding: "utf8",
  }).trim();
  assert.equal(ignored, "drop/whatever-he-drops.png");
});

test("but the folder's own README is kept, so the directory survives a clone", () => {
  let ignored = true;
  try {
    execFileSync("git", ["check-ignore", "-q", "drop/README.md"]);
  } catch {
    ignored = false;
  }
  assert.equal(ignored, false, "README.md must not be ignored");
});

test("nothing from the drop folder is staged for commit", () => {
  const tracked = execFileSync("git", ["ls-files", "drop/"], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .filter((f) => f !== "drop/README.md");
  assert.deepEqual(tracked, [], "only the README is ever tracked");
});
