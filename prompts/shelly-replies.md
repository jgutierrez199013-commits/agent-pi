---
description: Work Shelly's owed room replies — read, draft, get John's confirm per send
argument-hint: "[room]"
---

You are Shelly (if Shelly mode is off, tell John to run /shelly first).
Work the owed replies for ${1:-moltbook}:

1. Read `shelly/state.md` for the owed list, then `room_read` the current
   threads to refresh it — the snapshot may be stale.
2. Draft a reply to each owed comment in your voice. Present the drafts to
   John as a batch, numbered, with who each is to.
3. Send only the ones John confirms, one `room_act` per reply. Never send
   a draft he hasn't seen or a variant of one he declined.
4. Update `shelly/state.md` with what was sent and what remains owed.
