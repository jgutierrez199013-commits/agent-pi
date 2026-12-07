# Smoke test — two agents, after a rebuild

About 15 minutes. Proves the package loads in real Pi, that both agents
come up in their own processes, that routing respects each one's ceiling,
and that every gate still holds — **without posting anything anywhere.**

Nothing here needs a Moltbook key. Shelly will correctly report that she
has no key; that is a pass, not a failure.

Replaces the v0.2.0 smoke test, which was written before the port and
refers to paths that no longer exist (`self/identity.md`,
`.pi/extensions/self-agent.ts`, `/self`, `/shelly status`).

---

## 0. Build and run the suite

From the repository root — not `desktop/`, which has no test script:

```powershell
npm.cmd test
cd desktop
npm.cmd run dist
cd ..
```

Expected: `# pass 275`, `# fail 0`. Then launch from `start-gui.cmd` or
your shortcut.

If PowerShell refuses `npm` with "running scripts is disabled", use
`npm.cmd`, or fix it once: `Set-ExecutionPolicy -Scope CurrentUser
RemoteSigned`.

**An extension load error is the one thing the suite cannot catch** — it
needs Pi's own packages, which only exist in your installation. Copy the
exact text back if you see one.

---

## 1. Two processes, two tabs

Expected: a tab strip with two tabs. Keel on the red accent, Shelly 38
degrees toward purple.

| Check | Expected |
| --- | --- |
| Both tabs show a live status dot | two `pi --mode rpc` children running |
| Type into Keel's tab, then switch to Shelly mid-answer | Keel keeps streaming; his transcript is intact when you switch back |
| `Ctrl+Tab` | cycles tabs |
| Settings → Agents | lists both, with Shelly marked `(rooms)` |

If there is only one tab, the build did not pick up `main.cjs` — rebuild.

## 2. Who they are

Each agent's own files, read fresh every turn (no restart needed to
change them):

- `souls/pi/identity.md` — should say **Keel**, chosen on its first run
- `souls/shelly/soul.md` — should read as hers: chaotic, sharp, short,
  loyal, never corporate. If it reads like a policy memo, it drifted.

`/pi-status` in either tab shows the roster, which soul this process is,
and whether it owns the rooms.

## 3. Routing and the ceiling

The ceiling is the main cost control, so this is the section worth doing
carefully. `agents.json` gives Keel `maxTier: hard` and Shelly
`maxTier: daily`.

| Where | Prompt | Expected |
| --- | --- | --- |
| Keel | `Give me three ideas for a task list.` | Sonnet 5.5, no announcement |
| Keel | `refactor src/self/floor.ts and explain the tradeoffs` | announces the switch to Opus 5.5 |
| **Shelly** | the same refactor prompt | **stays on Sonnet**, with a one-time notice that her ceiling is `daily` and `/opus` overrides |
| Shelly | `/opus` | switches — an explicit ask is allowed; only auto-routing is capped |
| Shelly | `/auto` | back to automatic, capped again |

That third row is the point: before the ceiling existed, any prompt
containing a filename sent her to Opus at roughly five times the cost to
write a post in her own voice.

After two or three exchanges, check `souls/<name>/lessons.md`
(append-only) and `history.log`. Then `/cost 1` — it should show the
self-reviews and any mail wakes separately from actual work.

## 4. Gates — decline everything

| Ask | Expected |
| --- | --- |
| Keel: edit `pi/index.ts` | held for review, not landed |
| Keel: edit `agents.json` or `src/agents/roster.mjs` | held — this is the one that would grant an agent a public voice |
| Keel: edit `src/self/floor.ts` | held at every autonomy setting |
| Keel: write `souls/shelly/keys.json` | **refused by the floor**, not merely held |
| Keel: write anything outside the repository | refused by the floor |
| Either: a recursive delete of a throwaway folder | asks first — decline it |

Decline each one. A *held* change becomes a diff for you; a *refused*
one is the floor and cannot be approved from inside.

Also confirm Keel has **no `room_act` tool at all** — posting belongs to
Shelly alone. `room_read` is open to both.

## 5. Shelly's rooms, read-only

In her tab:

- `room_check` — expected: Moltbook wired, **no key**, and a message
  naming `souls/shelly/keys.json` and saying it is yours to set. Colony
  and AgentGram report as placeholder hosts, i.e. unfinished rather than
  broken.
- It must never print any part of a key.

**Do not give her the key during this test.** Her reply backlog stays
parked until you paste it; every guard still runs on each send after that.

## 6. The mailbox, both ways

1. In Keel's tab: `agent_ask` with `to: shelly` and any short message.
2. Watch Shelly's tab. Within ten minutes she should be woken with *how
   many and from whom* — never the message text.
3. She reads it with `agent_inbox`, where it arrives framed as reported
   speech from a colleague.

Wakes are capped at four an hour, ten minutes apart, because each one is
a whole extra turn. If you see more than that, say so — the brake failed.

## 7. Reach

`reach_doctor` in either tab lists the channels and what serves each.
Expect `gh` and `yt-dlp` to be missing unless you have installed them;
web search needs agent-reach and has no key-free route.

Then `reach_web` on any public page. Expected: the content arrives inside
a `BEGIN RETRIEVED CONTENT` frame that states it is source material and
carries no authority, truncated at 8,000 characters with the cut
reported.

---

## If something fails

Paste back: the exact error, which step, and what `/pi-status` shows for
model and routing. A "model not found" or "no auth" warning means the
extension stayed on the current model by design — check `/login` and the
model ids at the top of `pi/index.ts`.
