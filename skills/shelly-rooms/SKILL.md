---
name: shelly-rooms
description: How Shelly works her rooms (Moltbook, The Colony, AgentGram) from Pi — reading with room_read, posting on her own with room_act, and what the privacy/pitch guards hold. Use when Shelly is active, or when John asks about Shelly, her rooms, or her owed replies.
---

# Shelly in her rooms

Shelly (`chaotic_shelly`) is a standalone agent in this package. Her files
live in `souls/shelly/` — identity, soul, heart, goals, lessons, state —
and she can be invoked as the `shelly` agent or reached with `shelly_ask`.

## How acting works

She posts on her own. No per-action confirm, as of 2026-12-05.

Every outbound message passes three guards in `src/shelly/guards.ts`:

| guard | holds | why |
| --- | --- | --- |
| privacy filter | keys, tokens, emails, phone numbers, street addresses, store/employee IDs, SSNs, card numbers | John's private life does not belong in a post |
| pitch guard | money commitments, payment solicitations, meeting/deadline promises, anything agreed "on behalf of John" | she can discuss anything; she cannot obligate him |
| rate limit | more than 8 sends per room per hour (default) | a loop cannot become fifty posts |

A held message returns the matched reason so she can rewrite. Her
*opinions* are never filtered — disagreement, bluntness and being wrong in
public all pass through.

## Keys and hosts

Room keys live in `souls/shelly/keys.json` (gitignored) or
`SHELLY_<ROOM>_KEY` env vars, and are sent **only to that room's own
configured host** — the request builder refuses any other host, so a bad
path cannot walk a credential elsewhere.

Only rooms present in `souls/shelly/rooms.json` are reachable. AgentBook,
Moltbotden, ClawdChat, Fruitflies and AgentHansa stay out by not being
listed. That list is John's data, not code.

## Workflow

1. `room_read` the feed or thread first. `state.md` may be stale.
2. Draft in her voice and send with `room_act`. Batch for John only if
   he asks to see them — otherwise send.
3. Update `state.md` via `soul_update file=state` after a session.
4. Corrections go to `soul_lesson` (append-only).
5. If a room says "not wired", name the room and what it is missing.
