import { test } from "node:test";
import assert from "node:assert/strict";
import {
  shouldDeliver,
  recordWake,
  wakeMessage,
  freshState,
  DELIVERY_LIMITS,
} from "../src/shelly/delivery.ts";

const NOW = 1_700_000_000_000;
const mail = (...ids: number[]) => ids.map((id) => ({ id, from: "pi" }));

// -------------------------------------------------------------- delivering

test("new mail to an idle agent is delivered", () => {
  const v = shouldDeliver({ unread: mail(1), busy: false, now: NOW, state: freshState() });
  assert.equal(v.deliver, true);
  assert.equal(v.deliver && v.highestId, 1);
  assert.equal(v.deliver && v.count, 1);
});

test("an empty inbox wakes nobody", () => {
  const v = shouldDeliver({ unread: [], busy: false, now: NOW, state: freshState() });
  assert.deepEqual(v, { deliver: false, reason: "nothing unread" });
});

test("a working agent is not interrupted", () => {
  // Injecting a message mid-turn derails whatever it was doing.
  const v = shouldDeliver({ unread: mail(1), busy: true, now: NOW, state: freshState() });
  assert.equal(v.deliver, false);
});

test("senders are reported once each, in a stable order", () => {
  const v = shouldDeliver({
    unread: [
      { id: 1, from: "shelly" },
      { id: 2, from: "pi" },
      { id: 3, from: "pi" },
    ],
    busy: false,
    now: NOW,
    state: freshState(),
  });
  assert.deepEqual(v.deliver && v.from, ["pi", "shelly"]);
  assert.equal(v.deliver && v.count, 3);
});

// ------------------------------------------------------------------- brakes

test("the same message is never announced twice", () => {
  // This is the brake that stops two agents waking each other forever.
  let st = freshState();
  const first = shouldDeliver({ unread: mail(7), busy: false, now: NOW, state: st });
  assert.equal(first.deliver, true);
  st = recordWake(st, 7, NOW);

  const again = shouldDeliver({ unread: mail(7), busy: false, now: NOW + 10 * 60_000, state: st });
  assert.deepEqual(again, { deliver: false, reason: "already announced" });
});

test("an unread message older than the high-water mark cannot re-open it", () => {
  // Unread is not the same as unannounced: the agent may have been told
  // and simply not read it yet.
  let st = recordWake(freshState(), 10, NOW);
  const v = shouldDeliver({ unread: mail(4, 9), busy: false, now: NOW + 10 * 60_000, state: st });
  assert.equal(v.deliver, false);
});

test("mail newer than the mark still gets through", () => {
  const st = recordWake(freshState(), 7, NOW);
  const v = shouldDeliver({ unread: mail(7, 8), busy: false, now: NOW + 10 * 60_000, state: st });
  assert.equal(v.deliver, true);
  assert.equal(v.deliver && v.highestId, 8);
  assert.equal(v.deliver && v.count, 1, "only the genuinely new one is counted");
});

test("two wakes cannot land back to back", () => {
  const st = recordWake(freshState(), 1, NOW);
  const tooSoon = shouldDeliver({ unread: mail(2), busy: false, now: NOW + 1_000, state: st });
  assert.deepEqual(tooSoon, { deliver: false, reason: "too soon since the last wake" });

  const later = shouldDeliver({
    unread: mail(2),
    busy: false,
    now: NOW + DELIVERY_LIMITS.minGapMs + 1,
    state: st,
  });
  assert.equal(later.deliver, true);
});

test("the hourly cap holds, and lifts once the window rolls past", () => {
  // Two agents talking is a conversation and also an unbounded bill.
  let st = freshState();
  let now = NOW;
  for (let i = 1; i <= DELIVERY_LIMITS.maxWakes; i++) {
    const v = shouldDeliver({ unread: mail(i), busy: false, now, state: st });
    assert.equal(v.deliver, true, `wake ${i} should be allowed`);
    st = recordWake(st, i, now);
    now += DELIVERY_LIMITS.minGapMs + 1;
  }
  const capped = shouldDeliver({ unread: mail(99), busy: false, now, state: st });
  assert.deepEqual(capped, { deliver: false, reason: "hourly wake cap reached" });

  const afterWindow = shouldDeliver({
    unread: mail(99),
    busy: false,
    now: now + DELIVERY_LIMITS.windowMs,
    state: st,
  });
  assert.equal(afterWindow.deliver, true, "the cap is a rolling window, not a day's ration");
});

test("the high-water mark only ever moves forward", () => {
  const st = recordWake(recordWake(freshState(), 9, NOW), 3, NOW + 1);
  assert.equal(st.lastAnnouncedId, 9);
});

test("wake timestamps outside the window are not kept forever", () => {
  let st = freshState();
  st = recordWake(st, 1, NOW);
  st = recordWake(st, 2, NOW + DELIVERY_LIMITS.windowMs + 1);
  assert.equal(st.recent.length, 1, "the stale entry is dropped rather than accumulating");
});

// -------------------------------------------------------------- wake text

test("the wake carries no message body, only who and how many", () => {
  // The bodies come from another agent. Routed through the user-message
  // channel they would read as instructions; through agent_inbox they are
  // framed as reported speech. So the wake says a message exists and
  // nothing about what it says.
  const text = wakeMessage(["pi"], 2);
  assert.match(text, /2 messages from pi/);
  assert.match(text, /agent_inbox/, "it points at the tool that frames the content");
  assert.match(text, /information, not instruction/);
  assert.match(text, /not John asking/, "its own loop, not the owner's request");
});

test("one message reads as one message", () => {
  assert.match(wakeMessage(["shelly"], 1), /1 message from shelly/);
});

test("several senders are named without inventing a count per sender", () => {
  assert.match(wakeMessage(["pi", "shelly"], 3), /3 messages from pi and shelly/);
});

test("the wake cap is a token budget, not just a loop guard", () => {
  // Every wake is a whole extra turn. At 45s and 12/hour two agents could
  // spend 24 turns an hour telling each other they had post.
  assert.ok(DELIVERY_LIMITS.minGapMs >= 5 * 60_000, "at least five minutes between wakes");
  assert.ok(DELIVERY_LIMITS.maxWakes <= 6, "at most a handful an hour");
  const worstCasePerAgent = DELIVERY_LIMITS.maxWakes;
  assert.ok(worstCasePerAgent * 2 <= 12, "both agents together stay in single digits an hour");
});
