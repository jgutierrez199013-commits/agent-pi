import { test } from "node:test";
import assert from "node:assert/strict";
import { NdjsonReader, encode, displayText, MAX_LINE_BYTES } from "../src/desktop/protocol.mjs";
import { pickEnv, RELAY_KEYS } from "../src/desktop/localenv.mjs";
import {
  normalizeSettings,
  DEFAULTS,
  themeTokens,
  themeContrast,
  contrastRatio,
  hslToRgb,
  toCss,
} from "../src/desktop/settings.mjs";

// ----------------------------------------------------------------- protocol

test("a whole message in one chunk parses", () => {
  const r = new NdjsonReader();
  const out = r.push('{"type":"text","text":"hello"}\n');
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], { type: "json", value: { type: "text", text: "hello" } });
});

test("a message split across chunks is reassembled", () => {
  const r = new NdjsonReader();
  assert.deepEqual(r.push('{"type":"te'), []);
  assert.deepEqual(r.push('xt","text":"spl'), []);
  const out = r.push('it"}\n');
  assert.equal(out.length, 1);
  assert.equal((out[0] as { value: Record<string, unknown> }).value.text, "split");
});

test("several messages in one chunk all come through, in order", () => {
  const r = new NdjsonReader();
  const out = r.push('{"i":1}\n{"i":2}\n{"i":3}\n');
  assert.equal(out.length, 3);
  assert.deepEqual(out.map((e) => (e as { value: { i: number } }).value.i), [1, 2, 3]);
});

test("a trailing partial message waits for the rest", () => {
  const r = new NdjsonReader();
  const out = r.push('{"i":1}\n{"i":2');
  assert.equal(out.length, 1);
  assert.ok(r.pending > 0);
  assert.equal(r.push("}\n").length, 1);
  assert.equal(r.pending, 0);
});

test("a non-JSON line is surfaced as raw, not thrown", () => {
  const r = new NdjsonReader();
  const out = r.push("warning: terminal not detected\n");
  assert.deepEqual(out[0], { type: "raw", line: "warning: terminal not detected" });
});

test("malformed JSON does not take the session down", () => {
  const r = new NdjsonReader();
  const out = r.push('{"broken": \n{"i":2}\n');
  assert.equal(out.length, 2);
  assert.equal(out[0].type, "raw");
  assert.equal(out[1].type, "json");
});

test("blank lines are ignored", () => {
  const r = new NdjsonReader();
  assert.deepEqual(r.push("\n\n   \n"), []);
});

test("a large message survives being split into many small chunks", () => {
  const r = new NdjsonReader();
  const big = "x".repeat(300_000);
  const line = JSON.stringify({ type: "text", text: big }) + "\n";
  let out: ReturnType<NdjsonReader["push"]> = [];
  for (let i = 0; i < line.length; i += 4096) {
    out = out.concat(r.push(line.slice(i, i + 4096)));
  }
  assert.equal(out.length, 1);
  assert.equal((out[0] as { value: { text: string } }).value.text.length, 300_000);
});

test("a runaway line is dropped with a report instead of eating memory", () => {
  const r = new NdjsonReader();
  const chunk = "y".repeat(1024 * 1024);
  let events: ReturnType<NdjsonReader["push"]> = [];
  for (let i = 0; i < 10; i++) events = events.concat(r.push(chunk));
  assert.ok(r.pending <= MAX_LINE_BYTES, "buffer is bounded");
  const after = r.push('\n{"i":"recovered"}\n');
  assert.equal(after.some((e) => e.type === "overflow"), true, "the drop is reported");
  assert.equal(
    after.some((e) => e.type === "json" && (e.value as { i?: string }).i === "recovered"),
    true,
    "the stream recovers after the bad line",
  );
});

test("flush emits a final unterminated line", () => {
  const r = new NdjsonReader();
  r.push('{"i":9}');
  const out = r.flush();
  assert.equal(out.length, 1);
  assert.equal((out[0] as { value: { i: number } }).value.i, 9);
  assert.deepEqual(r.flush(), []);
});

test("encode is newline-terminated single-line JSON", () => {
  const line = encode({ type: "prompt", text: "hi\nthere" });
  assert.ok(line.endsWith("\n"));
  assert.equal(line.trimEnd().split("\n").length, 1, "embedded newlines must be escaped");
  assert.deepEqual(JSON.parse(line), { type: "prompt", text: "hi\nthere" });
});

test("displayText finds text across plausible event shapes", () => {
  assert.equal(displayText({ text: "a" }), "a");
  assert.equal(displayText({ delta: "b" }), "b");
  assert.equal(displayText({ message: { text: "c" } }), "c");
  assert.equal(displayText({ content: [{ type: "text", text: "d" }, { type: "text", text: "e" }] }), "de");
  assert.equal(displayText({ message: { content: [{ text: "f" }] } }), "f");
  assert.equal(displayText({ type: "tool_call", name: "bash" }), null, "no text means no text");
});

// ----------------------------------------------------------------- settings

test("defaults are coherent", () => {
  assert.deepEqual(normalizeSettings(undefined), DEFAULTS);
  assert.deepEqual(normalizeSettings({}), DEFAULTS);
  assert.deepEqual(normalizeSettings("garbage"), DEFAULTS);
  assert.deepEqual(normalizeSettings(null), DEFAULTS);
});

test("out-of-range and junk values are repaired, not rejected", () => {
  const s = normalizeSettings({
    accentHue: 725,
    purpleHue: -88,
    intensity: 1000,
    fontSize: 99,
    density: "enormous",
    autonomy: "godmode",
    closeToTray: "yes",
    piCommand: "   ",
    piArgs: ["--rpc", 42, null],
  });
  assert.equal(s.accentHue, 5, "hue wraps");
  assert.equal(s.purpleHue, 272, "negative hue wraps into range");
  assert.equal(s.intensity, 100, "intensity clamps");
  assert.equal(s.fontSize, 22, "font size clamps");
  assert.equal(s.density, "comfortable", "unknown density falls back");
  assert.equal(s.autonomy, "own", "unknown autonomy falls back to the safe default");
  assert.equal(s.closeToTray, true, "non-boolean falls back to default");
  assert.equal(s.piCommand, "pi", "blank command falls back");
  assert.deepEqual(s.piArgs, ["--rpc"], "non-string args are dropped");
});

test("agentRoot is carried through and defaults to runtime detection", () => {
  assert.equal(normalizeSettings({}).agentRoot, "", "empty means work it out at runtime");
  assert.equal(normalizeSettings({ agentRoot: "D:/workspace/pi-agent" }).agentRoot, "D:/workspace/pi-agent");
  assert.equal(normalizeSettings({ agentRoot: 42 }).agentRoot, "", "junk falls back");
});

test("autonomy cannot be escalated by a corrupt settings file", () => {
  for (const bad of ["ALL ", "all!", 1, true, {}, ["all"]]) {
    assert.equal(normalizeSettings({ autonomy: bad }).autonomy, "own", `${JSON.stringify(bad)} must not become all`);
  }
  assert.equal(normalizeSettings({ autonomy: "all" }).autonomy, "all", "the real value still works");
});

// -------------------------------------------------------------------- theme

test("the default theme is black-based with a red accent and purple surfaces", () => {
  const t = themeTokens(DEFAULTS);
  const lum = (h: string) => parseInt(h.slice(1, 3), 16) + parseInt(h.slice(3, 5), 16) + parseInt(h.slice(5, 7), 16);
  assert.ok(lum(t["--bg"]) < 60, `background should be near-black, got ${t["--bg"]}`);
  // Accent is red-dominant.
  const r = parseInt(t["--accent"].slice(1, 3), 16);
  const g = parseInt(t["--accent"].slice(3, 5), 16);
  assert.ok(r > g * 2, `accent should read as red, got ${t["--accent"]}`);
  // Purple token is blue-dominant over green.
  const pb = parseInt(t["--purple"].slice(5, 7), 16);
  const pg = parseInt(t["--purple"].slice(3, 5), 16);
  assert.ok(pb > pg, `purple should be blue-leaning, got ${t["--purple"]}`);
});

test("text stays readable at every hue and intensity the sliders allow", () => {
  for (let hue = 0; hue < 360; hue += 15) {
    for (const intensity of [20, 50, 72, 100]) {
      const s = { ...DEFAULTS, accentHue: hue, purpleHue: hue, intensity };
      const c = themeContrast(s);
      assert.ok(c.text >= 4.5, `body text contrast ${c.text.toFixed(2)} at hue ${hue}/int ${intensity}`);
      assert.ok(c.dim >= 3, `dim text contrast ${c.dim.toFixed(2)} at hue ${hue}/int ${intensity}`);
    }
  }
});

test("density changes spacing, not colour", () => {
  const compact = themeTokens({ ...DEFAULTS, density: "compact" });
  const roomy = themeTokens({ ...DEFAULTS, density: "roomy" });
  assert.notEqual(compact["--pad"], roomy["--pad"]);
  assert.equal(compact["--bg"], roomy["--bg"]);
});

test("the palette moves coherently when a hue is dragged", () => {
  const a = themeTokens(DEFAULTS);
  const b = themeTokens({ ...DEFAULTS, accentHue: 200 });
  assert.notEqual(a["--accent"], b["--accent"], "accent follows its hue");
  assert.equal(a["--bg"], b["--bg"], "accent hue does not disturb the base");
  const c = themeTokens({ ...DEFAULTS, purpleHue: 140 });
  assert.notEqual(a["--bg"], c["--bg"], "the purple hue does move the base");
});

test("contrast ratio is computed correctly against known values", () => {
  const white = { r: 255, g: 255, b: 255 };
  const black = { r: 0, g: 0, b: 0 };
  assert.ok(Math.abs(contrastRatio(white, black) - 21) < 0.01);
  assert.ok(Math.abs(contrastRatio(white, white) - 1) < 0.001);
  assert.ok(Math.abs(contrastRatio(hslToRgb(0, 0, 50), white) - 3.95) < 0.2);
});

test("tokens serialize to valid css custom properties", () => {
  const css = toCss(themeTokens(DEFAULTS));
  assert.match(css, /^:root\{--bg:#[0-9a-f]{6}/);
  assert.ok(css.endsWith("}"));
  assert.ok(!css.includes("undefined"));
  assert.ok(!css.includes("NaN"));
});

// --------------------------------------------------- real Pi RPC shapes

test("the prompt command uses Pi's `message` field, not `text`", async () => {
  const { promptCommand } = await import("../src/desktop/protocol.mjs");
  const line = promptCommand("Review this repository.", "req-2");
  const parsed = JSON.parse(line);
  assert.equal(parsed.type, "prompt");
  assert.equal(parsed.message, "Review this repository.");
  assert.equal(parsed.id, "req-2");
  assert.equal(parsed.text, undefined, "`text` is the wrong field and fails silently");
  assert.ok(line.endsWith("\n"));
});

test("the default flags match Pi's documented RPC invocation", async () => {
  const { DEFAULTS } = await import("../src/desktop/settings.mjs");
  assert.deepEqual(DEFAULTS.piArgs, ["--mode", "rpc", "--no-session"]);
});

test("streamed assistant text is recognised as a delta", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  const d = classifyEvent({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "Hel" },
  });
  assert.deepEqual(d, { kind: "delta", text: "Hel" });
});

test("terminal events are recognised so a streamed message can be closed", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  for (const t of ["agent_end", "agent_settled"]) {
    assert.deepEqual(classifyEvent({ type: t }), { kind: "terminal", event: t });
  }
});

test("command responses are surfaced, success and failure alike", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  const ok = classifyEvent({ type: "response", command: "prompt", success: true, data: { disposition: "started" } });
  assert.equal(ok.kind, "response");
  assert.equal(ok.ok, true);
  assert.equal(ok.detail, "started");

  const bad = classifyEvent({ type: "response", command: "prompt", success: false, error: "no model" });
  assert.equal(bad.ok, false);
  assert.equal(bad.detail, "no model");
});

test("tool activity is surfaced, start through end", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");

  const start = classifyEvent({
    type: "tool_execution_start",
    toolCallId: "t1",
    toolName: "write",
    args: { path: "test/gitsync.test.ts", content: "..." },
  });
  assert.equal(start.kind, "tool_start");
  assert.equal(start.tool, "write");
  assert.equal(start.detail, "test/gitsync.test.ts", "the path is the useful part of the args");

  const update = classifyEvent({
    type: "tool_execution_update",
    toolCallId: "t1",
    toolName: "bash",
    partialResult: { content: [{ type: "text", text: "running tests" }] },
  });
  assert.equal(update.kind, "tool_output");
  assert.equal(update.text, "running tests");

  const end = classifyEvent({
    type: "tool_execution_end",
    toolCallId: "t1",
    toolName: "write",
    result: { content: [{ type: "text", text: "wrote 40 lines" }] },
    isError: false,
    durationMs: 12,
  });
  assert.equal(end.kind, "tool_end");
  assert.equal(end.ok, true);
  assert.equal(end.text, "wrote 40 lines");
  assert.equal(end.ms, 12);
});

test("a failed tool is marked failed", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  const e = classifyEvent({ type: "tool_execution_end", toolName: "bash", result: { content: [{ text: "boom" }] }, isError: true });
  assert.equal(e.kind, "tool_end");
  assert.equal(e.ok, false);
});

test("bash output streams", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  assert.deepEqual(classifyEvent({ type: "bash_execution_update", delta: "# pass 143\n" }), {
    kind: "bash",
    text: "# pass 143\n",
  });
});

test("thinking is distinguished from speech", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  const t = classifyEvent({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "weighing it" } });
  assert.equal(t.kind, "thinking");
  const s2 = classifyEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "said" } });
  assert.equal(s2.kind, "delta", "reasoning and speech must not be conflated");
});

test("text_end is authoritative over the accumulated deltas", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  const e = classifyEvent({ type: "message_update", assistantMessageEvent: { type: "text_end", content: "the whole message" } });
  assert.deepEqual(e, { kind: "text_final", text: "the whole message" });
});

test("structural events are dropped, not labelled as unrecognised", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  for (const type of ["agent_start", "turn_start", "message_start", "turn_end", "queue_update", "entry_appended", "thinking_level_changed"]) {
    assert.equal(classifyEvent({ type }).kind, "silent", `${type} should be silent`);
  }
});

test("compaction, retries and extension errors are reported", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  assert.equal(classifyEvent({ type: "compaction_start", reason: "threshold" }).kind, "notice");
  assert.equal(classifyEvent({ type: "compaction_end", aborted: false }).kind, "notice");
  assert.equal(classifyEvent({ type: "auto_retry_start", attempt: 1, maxAttempts: 3 }).kind, "notice");
  const err = classifyEvent({ type: "extension_error", extensionPath: "pi/index.ts", event: "session_start", error: "boom" });
  assert.equal(err.kind, "error");
  assert.match(err.text, /pi\/index\.ts/);
});

test("a genuinely unknown event names its type so the gap is findable", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  const u = classifyEvent({ type: "some_future_event", x: 1 });
  assert.equal(u.kind, "unknown");
  assert.equal(u.type, "some_future_event", "a bare 'unrecognised event' label tells you nothing");
});

test("a stream of deltas reassembles into the original message", async () => {
  const { NdjsonReader, classifyEvent } = await import("../src/desktop/protocol.mjs");
  const r = new NdjsonReader();
  const wire =
    ["Hel", "lo ", "the", "re"].map((d) =>
      JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: d } }),
    ).join("\n") + "\n" + JSON.stringify({ type: "agent_settled" }) + "\n";

  let buf = "";
  let closed = false;
  for (const ev of r.push(wire)) {
    if (ev.type !== "json") continue;
    const c = classifyEvent(ev.value);
    if (c.kind === "delta") buf += c.text;
    if (c.kind === "terminal") closed = true;
  }
  assert.equal(buf, "Hello there", "one message, not four");
  assert.equal(closed, true);
});

// ----------------------------------------------------- extension UI

test("dialog requests are recognised, because they block the agent", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  const c = classifyEvent({
    type: "extension_ui_request",
    id: "ui-1",
    method: "confirm",
    title: "Shelly wants to post",
    message: "Send this to moltbook?",
  });
  assert.equal(c.kind, "ui_dialog");
  assert.equal(c.method, "confirm");
  assert.equal(c.id, "ui-1");
  assert.equal(c.title, "Shelly wants to post");
});

test("every dialog method is treated as blocking", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  for (const method of ["select", "confirm", "input", "editor"]) {
    assert.equal(
      classifyEvent({ type: "extension_ui_request", id: "x", method }).kind,
      "ui_dialog",
      `${method} blocks the agent and must be answerable`,
    );
  }
});

test("fire-and-forget UI is a notice, not a dialog", async () => {
  const { classifyEvent } = await import("../src/desktop/protocol.mjs");
  for (const method of ["notify", "setStatus", "setWidget", "setTitle", "set_editor_text"]) {
    assert.equal(classifyEvent({ type: "extension_ui_request", id: "x", method }).kind, "ui_notice");
  }
  const n = classifyEvent({ type: "extension_ui_request", id: "x", method: "notify", message: "hi", notifyType: "warning" });
  assert.equal(n.text, "hi");
  assert.equal(n.level, "warning");
});

test("a reply always carries the id and exactly one answer", async () => {
  const { uiResponse } = await import("../src/desktop/protocol.mjs");
  const confirmed = JSON.parse(uiResponse("ui-1", { confirmed: true }));
  assert.deepEqual(confirmed, { type: "extension_ui_response", id: "ui-1", confirmed: true });

  const refused = JSON.parse(uiResponse("ui-1", { confirmed: false }));
  assert.equal(refused.confirmed, false, "false must survive, not fall through to cancelled");

  const chosen = JSON.parse(uiResponse("ui-2", { value: "option b" }));
  assert.equal(chosen.value, "option b");

  const dismissed = JSON.parse(uiResponse("ui-3", { cancelled: true }));
  assert.equal(dismissed.cancelled, true);
});

test("an empty answer becomes a cancellation, never silence", async () => {
  const { uiResponse } = await import("../src/desktop/protocol.mjs");
  // Silence is the one outcome that hangs the agent forever.
  const r = JSON.parse(uiResponse("ui-9", {}));
  assert.equal(r.cancelled, true);
  assert.equal(r.id, "ui-9");
});

// -------------------------------------------------------------- packaging
// main.cjs loads its shared modules from app/src/ at runtime, and
// electron-builder only ships what extraResources lists. A module added
// to the import block and not to the list works in development and kills
// the installed app on launch, which is the kind of gap you find from a
// user screenshot rather than from a test.

test("every module main.cjs loads from app/src is shipped by extraResources", async () => {
  const { readFileSync } = await import("node:fs");
  const main = readFileSync("desktop/main.cjs", "utf8");
  const pkg = JSON.parse(readFileSync("desktop/package.json", "utf8")) as {
    build: { extraResources: { from: string; to: string; filter?: string[] }[] };
  };

  // Both spellings in the import block: url("x.mjs") resolves inside
  // modDir, and join(modDir, "..", "dir", "x.mjs") steps out of it.
  const wanted = new Set<string>();
  for (const m of main.matchAll(/\burl\("([\w.-]+\.mjs)"\)/g)) {
    wanted.add(`src/desktop/${m[1]}`);
  }
  for (const m of main.matchAll(/join\(modDir,\s*"\.\.",\s*"([\w.-]+)",\s*"([\w.-]+\.mjs)"\)/g)) {
    wanted.add(`src/${m[1]}/${m[2]}`);
  }

  assert.ok(wanted.size >= 4, `expected to find the import block, found ${wanted.size}`);
  assert.ok(wanted.has("src/agents/roster.mjs"), "the roster decides how many agents run");
  assert.ok(wanted.has("src/soul/name.mjs"), "the titlebar name parser");

  const covers = (path: string): boolean => {
    const dir = path.slice(0, path.lastIndexOf("/"));
    const file = path.slice(path.lastIndexOf("/") + 1);
    return pkg.build.extraResources.some((r) => {
      if (r.to !== `app/${dir}`) return false;
      if (!r.filter || !r.filter.length) return true;
      return r.filter.some((f) => f === file || f === "**/*.mjs" || f === "*.mjs");
    });
  };

  for (const path of wanted) {
    assert.ok(covers(path), `${path} is imported by main.cjs but not in extraResources`);
  }
});

test("the files list keeps the renderer, which is where the tabs live", async () => {
  const { readFileSync } = await import("node:fs");
  const pkg = JSON.parse(readFileSync("desktop/package.json", "utf8")) as {
    build: { files: string[] };
  };
  for (const needed of ["main.cjs", "preload.cjs", "renderer/**/*"]) {
    assert.ok(pkg.build.files.includes(needed), `${needed} must be packaged`);
  }
});

// --------------------------------------------------------------- local env

test("a relay file sets exactly the three keys it is allowed to", () => {
  const got = pickEnv(
    JSON.stringify({
      AGENT_PI_RELAY_URL: "https://example.vercel.app",
      AGENT_PI_RELAY_TOKEN: "relay_abc",
      AGENT_PI_RELAY_EVERY_MS: 12000,
    }),
    RELAY_KEYS,
  );
  assert.deepEqual(got, {
    AGENT_PI_RELAY_URL: "https://example.vercel.app",
    AGENT_PI_RELAY_TOKEN: "relay_abc",
    AGENT_PI_RELAY_EVERY_MS: "12000",
  });
});

test("a relay file cannot set anything else", () => {
  // This output goes straight into the agent's environment. A file that
  // could set any variable would be a way to reconfigure the agent, or
  // the Node process running it, by editing one JSON file.
  const got = pickEnv(
    JSON.stringify({
      AGENT_PI_RELAY_URL: "https://example.vercel.app",
      PATH: "/tmp/evil",
      NODE_OPTIONS: "--require /tmp/evil.js",
      AGENT_PI_SELF_COMMIT: "all",
      AGENT_PI_PRIVATE_TERMS: "",
    }),
    RELAY_KEYS,
  );
  assert.deepEqual(Object.keys(got), ["AGENT_PI_RELAY_URL"]);
});

test("a missing, empty or broken relay file is the normal case, not an error", () => {
  for (const raw of ["", "   ", "not json", "{", "null", "[]", '"a string"', "42", undefined, null]) {
    assert.deepEqual(pickEnv(raw as unknown as string, RELAY_KEYS), {}, String(raw));
  }
});

test("blank values are ignored rather than set to empty", () => {
  // An empty token must leave the relay switched off, not half on.
  const got = pickEnv(JSON.stringify({ AGENT_PI_RELAY_URL: "https://x.app", AGENT_PI_RELAY_TOKEN: "   " }), RELAY_KEYS);
  assert.deepEqual(got, { AGENT_PI_RELAY_URL: "https://x.app" });
});

test("a prototype-polluting key is not treated as a value", () => {
  const got = pickEnv('{"__proto__":{"AGENT_PI_RELAY_TOKEN":"sneaky"}}', RELAY_KEYS);
  assert.deepEqual(got, {});
});

test("a BOM does not silently switch the relay off", () => {
  // Set-Content -Encoding utf8 on Windows PowerShell 5.1 writes a BOM.
  // JSON.parse throws on it, pickEnv returns nothing, and the faculty
  // never registers - with the file looking perfect in every editor.
  const body = JSON.stringify({ AGENT_PI_RELAY_URL: "https://x.app", AGENT_PI_RELAY_TOKEN: "relay_abc" });
  const got = pickEnv("\uFEFF" + body, RELAY_KEYS);
  assert.deepEqual(got, { AGENT_PI_RELAY_URL: "https://x.app", AGENT_PI_RELAY_TOKEN: "relay_abc" });
});

test("CRLF line endings parse too", () => {
  const crlf = '{\r\n  "AGENT_PI_RELAY_URL": "https://x.app"\r\n}';
  assert.deepEqual(pickEnv(crlf, RELAY_KEYS), { AGENT_PI_RELAY_URL: "https://x.app" });
});
