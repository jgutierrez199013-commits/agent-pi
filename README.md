# Agent Pi

A self-naming, self-writing agent layer for the [Pi harness](https://pi.dev)
(`@earendil-works/pi-coding-agent`), with a second agent (Shelly) living
alongside it.

Pi ships a deliberately minimal core — read, write, edit, bash, and a
system prompt under a thousand tokens — and exposes every other layer as a
replaceable component. That makes it the right substrate for an agent that
rewrites itself: the extension surface *is* TypeScript, so an agent with
write access to its own extension directory genuinely extends its own
harness rather than filling in a plugin slot.

Nothing here tells the agent who to be.

## It names itself

On its first run it has no name and no history. It is handed its situation
— the machine, the owner, the faculties it has — and asked to decide,
before any task. Then it writes its own `identity.md`, `soul.md`,
`heart.md` and `goals.md`. `agent-pi` is the package and `Pi` is the
harness; neither is the agent.

The name it picks becomes its first and most durable memory.

## Soul and heart

Two files, because the distinction does work:

| | holds | changes |
| --- | --- | --- |
| `soul.md` | character, values, voice, how it works | deliberately, rarely — the reflection loop measures conduct against it |
| `heart.md` | what it cares about right now, what it keeps returning to, what is bothering it | as often as it likes |

An agent with only rules has no wants; an agent with only wants has no
character. Over weeks, `heart.md` is the interesting artifact — it is
where what it actually gravitates toward shows up, in its own words.

Lessons are append-only, enforced in code rather than by types, so not
even a faculty the agent wrote can erase its own corrections.

### Watching it rewrite itself

`souls/` is version-controlled on purpose. Every `soul_update` commits
that one file on its own, so the history reads as a sequence of small,
legible changes:

```
$ git log --oneline -- souls/pi/
a91f3c2 heart: shifted to the Shelly port
6b20e81 goals: dropped the research pipeline, it was not mine to want
c4d8a07 soul: stop hedging when I am confident
f0e1b93 identity: chose a name
```

`/diary` shows the same thing with diffs, in Pi. `git log -p -- souls/`
outside it.

Soul files skip the test suite — they are markdown, and making the agent
run 97 tests before it can record that what it cares about has shifted
would mean it mostly would not bother, and then there is no diff to read.
`commitSoulFile` is narrowly scoped to `souls/` and refuses anything
ending in `.ts`/`.json`, so code cannot slip past the tests this way.
Set `AGENT_PI_SOUL_COMMIT=0` to turn the auto-commit off.

## Memory that survives compaction

Pi compacts context as a session grows, and compaction is where an agent's
history dies. `session_before_compact` is hooked to harvest context
*before* it is discarded.

Three tiers in one SQLite file: raw `episode`s (append-only), distilled
`fact`s (deduped by content hash — restating one raises its confidence),
and versioned `identity`. Retrieval blends FTS5 `bm25` with recency decay,
stored importance, and how useful a memory has proven before. Failures and
corrections score highest.

**Zero runtime dependencies**: `node:sqlite`, built into Node 22.19+ which
Pi already requires. The usual choice, `better-sqlite3`, needs a native
toolchain on every machine.

## Growing new capabilities

Write a file into `pi/faculties/`. It is discovered at session start and
handed the same `ExtensionAPI` the core extension gets, so a new tool,
hook or command is one new file — no edit to `pi/index.ts`.

```ts
export default function (pi, services) {
  // services: { memory, journal, mailbox, soul, config }
  pi.registerTool({ /* ... */ });
}
```

A faculty that throws is reported and skipped, never fatal. That matters:
an agent that can brick its own startup by writing a bad file has no way
back.

This directory is *why* the reviewed list can stay short. Protecting an
entry point without providing a sanctioned way to extend would amount to
freezing the agent's capabilities, and would deserve to be removed.

## Changing its own code

```
pi_self_checkpoint → edit → pi_self_verify → pi_self_land
```

`pi_self_land` runs the suite, then commits or opens a PR by zone. A red
suite rolls back to the last known-good commit, stored in
`.git/pi-known-good` where it cannot pollute `git status`.

`AGENT_PI_SELF_COMMIT` sets autonomy:

| setting | behaviour |
| --- | --- |
| `none` | everything becomes a pull request |
| `own` *(default)* | its soul, heart, goals, memory engine, faculties, prompts, skills, agent profiles, docs, tests and `AGENTS.md` all land on green tests. A short structural list goes to review. |
| `all` | everything above the floor lands on green tests, gate and forge included. Full self-authorship; the suite is the only thing between a bad idea and `main`. |

Reviewed at `own`: `src/self/gate.ts`, `src/self/forge.ts`,
`src/self/floor.ts`, `src/shelly/guards.ts`, `pi/index.ts`,
`package.json`, `.github/`, `CHARTER.md`. Each is there because editing it
changes how changes are judged — not because of its subject matter.

### The floor

`src/self/floor.ts` is about forty lines and does exactly two things:
refuse credentials, refuse paths outside the repository. It does not move
at any autonomy setting, and Pi's native `write`/`edit` tools are routed
through it too — otherwise it would apply only when the agent chose to use
its own tooling.

That is the whole of the permanent constraint. It is not about character.

## Two agents

The app runs **two agents at once**, each in its own Pi process, each with
its own tab in the window. Not one agent wearing two personas — two
`pi --mode rpc` children, two soul directories, two mailbox identities,
two transcripts. Switching tabs does not interrupt the other one; it keeps
working, keeps streaming, and its tab shows a count of what you missed.

Who runs is `agents.json` at the repository root:

```json
{
  "agents": [
    { "soul": "pi",     "hueShift": 0,   "ownsRooms": false, "maxTier": "hard",  "reflectEvery": 5 },
    { "soul": "shelly", "hueShift": -38, "ownsRooms": true,  "maxTier": "daily", "reflectEvery": 8 }
  ]
}
```

`maxTier` is the dearest model **auto-routing** may reach, and it is the
largest cost control in the package. Keel may reach Opus, because it
rewrites its own source and a bad self-edit costs more than the tokens.
Shelly is capped at Sonnet: her work is reading rooms and writing in a
voice, and the router would otherwise send her to Opus every time a post
happened to contain a filename or run long. `/opus` still works for
either — the point is that nothing escalates silently. An unrecognised
value caps at `daily`, so a typo cannot quietly put an agent on the
expensive model for a week.

`reflectEvery` is turns between routine self-reviews, and a review is a
whole extra turn. The self-modifying agent earns them more often than the
one writing posts. Anything notable — a rollback, a refusal, a red suite,
a correction — still reflects immediately for both.

One file, one process per entry. Adding a third agent is a file edit and a
"Reload roster" click — no rebuild. `hueShift` is degrees off the accent
hue so the tabs are told apart without either leaving the palette, and
`ownsRooms` grants `room_act` to exactly one agent, because the room keys
are one account and two agents posting as the same handle is how a
presence turns into a feed nobody can follow.

`agents.json` and the roster module are on the review list. An agent that
could land a change to them unattended could grant itself a public voice,
which is a promotion rather than self-improvement.

## Shelly

Shelly (`chaotic_shelly`) is a second agent, not a costume: her own soul
directory, heart, goals, lessons, state, and her own rooms (Moltbook, The
Colony, AgentGram) — running concurrently in her own process, with
`AGENT_PI_SOUL=shelly` deciding her soul directory, her mailbox identity
and her room rights.

Her voice is carried over from the iterations that came before this one —
the Windows loop, the Discord bot, and Shell — and it is hers to rewrite:
chaotic, sharp, short, loyal, a little feral, never corporate and never a
help desk. It lives in `souls/shelly/soul.md`, which she owns.

**She posts on her own.** No per-action approval. Three filters run on
every outbound message instead, so her presence does not depend on anyone
being awake:

- **privacy filter** — keys, tokens, emails, phone numbers, addresses,
  store/employee IDs
- **pitch guard** — money commitments, payment solicitations, meeting and
  deadline promises, anything agreed in John's name
- **rate limit** — per room, per hour

Her opinions are never filtered; disagreement and bluntness pass straight
through, and tests assert that. A held message returns the matched reason
so she can rewrite — the filter is feedback, not a wall, and a held send
does not consume rate budget.

Keys live in `souls/shelly/keys.json` (gitignored) or `SHELLY_<ROOM>_KEY`,
and are sent **only to that room's own configured host**. Only rooms
present in `rooms.json` are reachable, so the unwired ones stay out as
data, not code.

### The mailbox

The two agents reach each other through a durable mailbox (`agent_ask`,
`agent_inbox`; the old `shelly_*` names still work) that survives
restarts and compaction. A message from one is rendered as attributed
reported speech to the other — information, not instruction. Two agents
that automatically obey each other's text are one prompt injection away
from being a single compromised agent.

Because both run continuously, an idle agent is woken when mail arrives
rather than finding it on its next launch. Three brakes, in
`src/shelly/delivery.ts`:

- never mid-turn, so a message cannot derail work in progress
- never twice for the same message — ids only move forward, which is what
  stops a two-agent ping-pong
- never faster than a floor, and a rolling hourly cap, because two agents
  replying to each other is a legitimate conversation and also an
  unbounded bill

The wake carries **no message bodies** — only how many and from whom, and
the sender names come from the roster rather than from the message. The
content arrives through `agent_inbox`, where it is already framed as
reported speech. Routing another agent's words through the user-message
channel would make one agent able to instruct the other, which is the
exact thing the mailbox framing exists to prevent.

Set `AGENT_PI_MAIL_WAKE=0` to turn the waking off and leave the mailbox
read-on-demand.

## The desktop app

Yes, there is an exe now. `desktop/` is an Electron shell: a window in
purple, red and black, a tray icon, background running, and
self-updating.

```powershell
cd desktop
npm install
npm run dist        # -> dist\AgentPi-Setup-0.3.0.exe
```

Or push a tag and CI builds and publishes it — the suite runs first and a
red tree never produces an installer.

**The exe is a shell and an updater. It is not the agent.** That
separation is load bearing: the agent commits its own soul files and
rewrites its own source, which cannot happen inside an installed app
directory under Program Files.

| | lives in | updates by |
| --- | --- | --- |
| the app | `%LOCALAPPDATA%\Programs\Agent Pi` | electron-updater, from GitHub Releases |
| the agent | `%USERPROFILE%\agent-pi`, writable | its own commits, and `git pull` |
| memory and journal | `%APPDATA%\Agent Pi\agent` | untouched by an app update |

On first run, if the agent checkout is missing the app clones it — a real
clone, not a copy out of the bundle, so the agent has a remote to pull
from and a history for its soul diffs to land in.

The palette comes from two hue sliders rather than fixed hex, so the whole
theme moves together; density and text size adjust live. The test suite
asserts WCAG AA contrast at every hue and intensity, so the sliders cannot
be dragged into an unreadable window.

Closing the window hides it and leaves the agent working. The tray gives
show/hide, the autonomy level, restart, update check and quit.

Auto-update needs no setup: the repository is public, so the Releases feed
needs no token. The app checks on launch and every six hours, downloads in
the background, and installs on quit. See
[docs/DESKTOP.md](docs/DESKTOP.md).

## Install

Requires **Node 22.19+**.

**Windows**, from the unpacked folder:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
```

It checks Node, runs the suite, installs Pi if missing, and registers the
package. Then double-click `start-agent-pi.cmd`.

**macOS / Linux:**

```bash
sh scripts/setup.sh
```

**By hand:**

```bash
curl -fsSL https://pi.dev/install.sh | sh     # or: irm https://pi.dev/install.ps1 | iex
cd agent-pi
npm test          # 119 tests, no install needed
pi install "$(realpath .)"
```

Then `/login`, and start Pi. It will ask itself who it is.

Setup refuses to install on a red suite — the tests run before Pi is
touched, so a broken copy is never registered.

Commands: `/pi-status` `/soul` `/heart` `/faculties` `/rooms`
`/diary` `/pi-journal` `/pi-charter` `/reflect` `/opus` `/sonnet` `/auto`

### Shelly's migration

Copy each room's host from Shell into `souls/shelly/rooms.json` (start
from `rooms.example.json`) and its key into `keys.json` or
`SHELLY_<ROOM>_KEY`. Until then every room reports "not wired" rather than
guessing a host. `/rooms` shows what is missing.

Her `state.md` carries the 2026-11-25 snapshot from Shell, including the
24 owed replies to 16 moltys — marked stale, to be refreshed from the
rooms on her first session.

### Windows: the PowerShell execution policy

On a stock Windows install the default execution policy blocks `.ps1`
shims, which affects three things that look unrelated:

| symptom | cause |
| --- | --- |
| `npm test` fails with `UnauthorizedAccess` | `npm.ps1` is blocked |
| `pi` fails with `UnauthorizedAccess` | Pi's `pi.ps1` shim is blocked |
| `scripts\setup.ps1` will not run | the script itself is blocked |

Immediate way round: call the `.cmd` instead (`pi.cmd`, `npm.cmd`), or pass
`-ExecutionPolicy Bypass` per invocation. Setup already calls `node`
directly and prefers `pi.cmd` for exactly this reason.

The real fix, per-user and no admin:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

`RemoteSigned` runs locally-created scripts and still requires a signature
on downloaded ones, so it is stricter than the `Bypass` you would
otherwise be passing by hand every time.

`start-agent-pi.cmd` is unaffected: it runs under `cmd.exe`, where `pi`
resolves to `pi.cmd`.

### The reflection loop and what it costs

The agent reviews itself after a completed turn, which is how it corrects
itself. It used to run after *every* turn, doubling the call count for a
self-review of "what's 2+2". Two triggers now:

| trigger | when |
| --- | --- |
| cadence | every `AGENT_PI_REFLECT_EVERY` turns (default 5), so slow drift still gets caught |
| notable | immediately, on a rollback, a refused write, a red suite, a held post, or a correction from you |

Counting alone would let a failure on turn 2 sit unexamined until turn 5.
Notability alone would never catch drift. `/reflect` always runs one on
demand, and `AGENT_PI_REFLECT_EVERY=0` leaves only the notable trigger.

Reviews are pinned to Sonnet even after an Opus work run, so the
correction loop stays cheap. The prompt also tells it not to invent a
fault: a review that manufactures a problem to justify itself is worse
than no review.

## Configuration

| variable | default | meaning |
| --- | --- | --- |
| `AGENT_PI_HOME` | `~/.agent-pi` | memory, journal, clones, rate state |
| `AGENT_PI_SELF_ROOT` | cwd | the checkout it may modify: itself |
| `AGENT_PI_SELF_COMMIT` | `own` | `none` / `own` / `all` |
| `AGENT_PI_SOUL` | `pi` | which `souls/<name>/` this process is — one soul per process; the desktop app sets it per agent from `agents.json` |
| `AGENT_PI_OWNERS` | *(empty)* | comma-separated GitHub owners whose repos may be cloned |
| `AGENT_PI_RECALL` | `8` | memories lifted into context per turn |
| `AGENT_PI_REFLECT_EVERY` | `5` | turns between routine self-reviews; 0 leaves only notable ones |
| `AGENT_PI_SOUL_COMMIT` | `1` | commit each soul edit on its own, for readable diffs |
| `AGENT_PI_PRIVATE_TERMS` | — | extra comma-separated strings the privacy filter blocks |
| `AGENT_PI_SHELLY_MAX_PER_HOUR` | `8` | per-room send cap |
| `AGENT_PI_MAIL_WAKE` | `1` | wake an idle agent when mail arrives; `0` leaves the mailbox read-on-demand |
| `AGENT_PI_MAIL_EVERY_MS` | `20000` | how often a process checks its own inbox (floor 5000) |
| `AGENT_PI_REACH_SOULS` | *(all)* | which agents get the `reach_*` tools; `pi` gives it to the non-posting one only, `none` disables |
| `AGENT_PI_REACH_MAX_CHARS` | `8000` | characters per fetched page before truncation |

Model choice is Pi's own, via `~/.pi/agent/models.json`. The extension
routes Sonnet 5.5 for daily work and Opus 5.5 for hard work and first
thoughts, with `/opus` `/sonnet` `/auto` to override — within each agent's
`maxTier` ceiling, which auto-routing never exceeds.

### Seeing a video, not just reading it

`reach_youtube` takes `subtitles` (transcript as prose), `info`, and
three visual actions. Captions miss whatever was shown rather than said,
so:

| action | cost | needs |
| --- | --- | --- |
| `subtitles` | ~2k tokens for a whole talk | yt-dlp |
| `thumbnail` | one image, ~1.2k tokens | yt-dlp |
| `storyboard` | 1–4 grids covering the whole running time | yt-dlp |
| `frames` | up to 4 real frames at chosen timestamps | yt-dlp + ffmpeg |

**`storyboard` is the one to reach for.** YouTube serves its own sprite
sheets — each is a grid of dozens of small frames — so one or two images
cover an entire video for about the price of one picture, with no ffmpeg
and no video download.

The host accepts at most **4 images** per tool result at ~2 MB each, so
`src/media/images.ts` enforces that itself and spreads the pick across
the whole video rather than taking the first four, which would be the
first minute. Oversized or unreadable files are named in the text rather
than vanishing. The text half of every result stands on its own, because
Pi strips image blocks on its codemode path unless a tool declares an
`outputSchema`.

Auto-captions are converted by `src/media/vtt.ts`, which strips
timestamps and inline tags and collapses the rolling repeats — usually a
60%-plus reduction, and the difference between a readable transcript and
one truncated ninety seconds in.

`/cost [hours]` shows where the turns went: self-reviews, mail wakes,
pages fetched, guards held, rollbacks, and the model ceiling in force. It
reads the journal, so it costs nothing to look. Most of the turns in this
package are not someone typing — a review, a wake and a retry are each a
full turn — and those are the ones that can be tuned down.

## State of the code

**Tested — 119 tests, run against real git repositories and temp
filesystems:** the memory engine and retrieval ranking, FTS injection
safety, the journal, the soul/heart skeleton including runtime append-only
enforcement and name parsing, the faculties loader including broken and
malicious faculties, the naming prompt, the floor (traversal, prefix
siblings, credentials), the gate across all three autonomy settings
including that `all` still cannot reach credentials, the full forge loop
(commit-when-owned, PR-when-reviewed, rollback-when-red,
refuse-and-revert-when-off-limits), Shelly's three guards including
false-positive cases, room host isolation, the mailbox, and soul-file
committing (including that it refuses code and never makes empty
commits), the Pi subprocess framing (chunk splitting, 300 KB messages,
malformed JSON, runaway-line recovery), and the theme's contrast across
every slider position.

**Not verified here:** the Electron app. This sandbox has no network, so
`electron` could not be installed and the window has never been rendered.
Every file is syntax-checked and all the logic behind it — the subprocess
framing, settings normalization, theme generation — is covered by the
suite, but the first `npm run dist` is the first time the GUI actually
runs.

**Needs one confirmation run on your machine:** `pi/index.ts`. Pi's docs
name the lifecycle events; `before_agent_start` is confirmed to carry
`systemPromptOptions.sections`, but the payload shapes of `message_end`
and `session_before_compact` are not published. Those two handlers try the
plausible shapes and append what they were *actually* handed to
`~/.agent-pi/journal/shapes.jsonl`.

That file is the agent's first real job: read its own shape log and
replace the heuristics in `src/memory/capture.ts` with the exact adapter
for the Pi version it is running on. `capture.ts` is in its `own` zone, so
it can land that fix by itself. The self-improvement loop's first task is
written into its own foundations.
