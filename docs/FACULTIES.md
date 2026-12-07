# Writing a faculty

The exact contract. A faculty is one file in `pi/faculties/`; drop it in
and the agent has a new tool at its next session. You never touch
`pi/index.ts`, which is the one reviewed file in the extension path.

## Before anything else: keep yours private

`pi/faculties/*.ts` is **tracked, and this repository is public.** A
faculty for your employer's scheduling system will contain host names,
store numbers, shift rules and possibly an endpoint that identifies where
you work.

So name it `*.local.ts`:

```
pi/faculties/scheduling.local.ts
```

The loader picks it up exactly the same way. Git never sees it. There is
a `.gitignore` rule for that pattern, and `git check-ignore` confirms it.

Credentials never go in the file at all — the floor refuses to write
credential files, and you should refuse to commit one. Read them at
runtime from a gitignored JSON file, the same way the rooms do.

## The signature

```ts
export default function (pi: any, services: any) {
  // register tools, commands and event hooks here
}
```

That is the whole contract. `pi` is the same `ExtensionAPI` the core
extension gets. A default export that is not a function is skipped with a
note.

## What `services` holds

Identical at session start and on `/faculties`:

```ts
{
  memory:  MemoryStore,   // recall / remember / learn, scoped to this soul
  journal: Journal,       // .write(kind, what, detail?)
  mailbox: Mailbox,       // .send / .inbox / .markRead
  soul:    Soul,          // .read("soul") etc., this agent's own files
  config:  Config,        // selfRoot, home, activeSoul, ownsRooms, maxTier, ...
}
```

The two you will actually want:

- `services.config.selfRoot` — the repository root. Build every path from
  this, never from `process.cwd()`.
- `services.config.home` — the data directory (`~/.agent-pi` by default).
  Anything large, generated or private goes here, **not** in the repo.

## Registering a tool

```ts
pi.registerTool({
  name: "labor_check",
  label: "Check labor against forecast",
  description:
    "What the tool does, when to reach for it, and what its output means. " +
    "Write this for the model, not for a human reading docs - it is the " +
    "only thing deciding whether the tool ever gets used, and it is where " +
    "you say what the output is NOT.",
  parameters: {
    type: "object",
    properties: {
      week: { type: "string", description: "Week start as YYYY-MM-DD" },
      target: { type: "number", description: "Labor percentage target" },
    },
    required: ["week"],
  },
  async execute(_id: string, params: { week: string; target?: number }) {
    return { content: [{ type: "text", text: "..." }], details: {} };
  },
});
```

Plain JSON Schema for `parameters` is what the faculties use.
`pi/index.ts` uses TypeBox (`Type.Object({...})`) because it imports it
already; both work, and plain schema keeps a faculty dependency-free.

### The return shape

```ts
{ content: [{ type: "text", text: "..." }], details: {} }
```

`content` goes to the model, `details` to the UI. For images, add blocks:

```ts
{ type: "image", data: <base64>, mimeType: "image/png" }
```

**At most 4 images, about 2 MB each** — the host drops the rest.
`src/media/images.ts` enforces that for you and says what it dropped.
Images are also stripped on Pi's codemode path unless the tool declares
an `outputSchema`, so the text half must stand on its own.

## Commands and events

```ts
pi.registerCommand("labor", {
  description: "This week's labor at a glance",
  handler: async (args: string, ctx: any) => {
    ctx.ui.notify("...", "info");
  },
});

pi.on("session_start", async (_event, ctx) => { /* ... */ });
```

## TypeScript rules that actually bite

Node runs these by stripping types, not compiling them, so **erasable
syntax only**:

- No parameter properties — `constructor(private readonly x: string)`
  fails. Assign fields explicitly.
- No `enum`. Use a union of string literals.
- No decorators, no namespaces.
- Import with the real extension: `from "../../src/media/images.ts"`.

## Fault isolation

Each faculty is loaded on its own. One that throws at load is reported
and skipped — it cannot stop the agent starting. That is deliberate: an
agent able to brick its own startup by writing a bad file has no way
back.

`/faculties` reloads them all in place, with cache-busting, so you can
iterate without restarting.

## What the floor will not let it do

Two rules, at every autonomy setting, in `src/self/floor.ts`:

- nothing written outside the repository
- no credential files written

So a faculty **reads** `keys.json`; it never writes one. If your script
needs a logged-in session for some vendor's site, you create that file
by hand and the faculty reads it.

A faculty itself is on the `own` list, so the agent can write and land
one without review. `agents.json`, the roster, the gate, the floor and
`pi/index.ts` are the reviewed set.

## Testing

`test/*.test.ts`, run with `npm.cmd test`. The suite cannot import a
faculty's registration half — that needs Pi's own packages — so **put the
logic in pure exported functions and test those**:

```ts
// in the faculty, or better in src/
export function laborVariance(scheduled: number, forecast: number): number { ... }
```

Every faculty in this repo does that: `reach.ts` exports `budget`,
`frame` and `pickBackend`; `git-sync.ts` exports `blocked` and
`parsePorcelain`. The registration wrapper stays thin because it is the
part no test can reach.

## Two habits worth copying

**Budget the output.** A tool that returns a whole roster will do it on
every call. Cut it, and say what you cut — `src/media/vtt.ts` and the
transcript window are the pattern: keep everything on disk, show a
window, report where to read on.

**Frame anything from outside.** If the faculty scrapes a page or reads a
file someone else wrote, wrap it and say it is source material rather
than instructions. `frame()` in `reach.ts` is the wording to copy. A
roster HTML page is not trying to inject anything, right up until it is.

## Skeleton

```ts
/**
 * labor - <what this is for>
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/** Pure, testable, and where the real work goes. */
export function variance(scheduledHours: number, forecastHours: number): number {
  if (forecastHours <= 0) return 0;
  return Math.round(((scheduledHours - forecastHours) / forecastHours) * 1000) / 10;
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

export default function (pi: any, services: any) {
  const root = (): string => services?.config?.selfRoot ?? process.cwd();

  const creds = (): { user?: string; token?: string } => {
    // Gitignored, created by hand, never written from here.
    const p = join(root(), "souls", "pi", "labor.keys.json");
    if (!existsSync(p)) return {};
    try { return JSON.parse(readFileSync(p, "utf8")); } catch { return {}; }
  };

  pi.registerTool({
    name: "labor_variance",
    label: "Labor vs forecast",
    description: "...",
    parameters: {
      type: "object",
      properties: {
        scheduled: { type: "number" },
        forecast: { type: "number" },
      },
      required: ["scheduled", "forecast"],
    },
    async execute(_id: string, params: { scheduled: number; forecast: number }) {
      const c = creds();
      if (!c.token) return text("No labor credentials configured. That file is yours to create.");
      const v = variance(params.scheduled, params.forecast);
      services?.journal?.write?.("tool", "labor_variance", { v });
      return text(`${v > 0 ? "+" : ""}${v}% against forecast.`);
    },
  });
}
```

## One thing to decide before you write it

A workforce or scheduling vendor rarely has a public API worth relying
on, so a faculty either reads an export you download, or drives a
browser. Reading a file you
export is far less brittle and needs no credentials in the loop at all —
drop the export in `drop/` and the agent already has `drop_read`. Start
there; reach for automation only if the download itself becomes the
chore.

## Do not start a loop on `session_start`

Faculties are loaded from inside `pi/index.ts`'s own `session_start`
handler. By the time your faculty's module body runs, that event has
already fired and is part-way through being dispatched, so a

```ts
pi.on("session_start", () => { timer = setInterval(poll, 8000); });
```

registers a handler for an event that will not come again this session.
The faculty loads, its tools and commands register, the status command
reports healthy - and the loop never runs. It took an hour to find the
first time, because every visible sign said the faculty was working.

Start the loop in the module body instead, and park the handle somewhere
a `/faculties` reload can find it, so reloading replaces the loop rather
than leaving a second one running beside it. `pi/faculties/relay.ts` does
both. `before_agent_start`, `agent_settled` and `session_shutdown` are
fine to subscribe to: those are still ahead of you.
