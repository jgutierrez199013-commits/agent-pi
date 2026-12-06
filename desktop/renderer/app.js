/* Agent Pi — renderer.
   No framework and no bundler: the UI is small enough that neither pays
   for itself, and it keeps the CSP strict (script-src 'self'). */

const api = window.agentPi;
const $ = (id) => document.getElementById(id);

const els = {
  transcript: $("transcript"), empty: $("empty"), input: $("input"), send: $("btnSend"),
  dot: $("statusDot"), name: $("agentName"), sub: $("agentSub"),
  panel: $("panel"), scrim: $("scrim"),
  swatches: $("swatches"), autonomyHint: $("autonomyHint"), versionLine: $("versionLine"),
};

let settings = null;

/* --------------------------------------------------------------------- theme
   Tokens are computed in the main process (src/desktop/settings.mjs) so the
   palette the tests verify is the palette the window paints. */
function applyTheme(tokens) {
  for (const [k, v] of Object.entries(tokens)) document.documentElement.style.setProperty(k, v);
  els.swatches.replaceChildren(
    ...["--bg", "--surface", "--border", "--purple", "--accent", "--accent-hi"].map((t) => {
      const i = document.createElement("i");
      i.style.background = `var(${t})`;
      i.title = t;
      return i;
    }),
  );
}

const AUTONOMY_HINT = {
  none: "Every change it makes to itself becomes a pull request for you to read.",
  own: "Its soul, heart, goals, memory engine and its own new tools land once the tests pass. Structural code waits for you.",
  all: "Anything above the floor lands once the tests pass, including the gate and the forge. The suite is the only thing between a bad idea and main.",
};

/* ---------------------------------------------------------------- transcript */

function render(entry) {
  if (els.empty) els.empty.remove();

  const div = document.createElement("div");
  div.className = `msg ${entry.kind}`;

  if (entry.text) div.textContent = entry.text;

  // An unrecognised event shape is shown, not swallowed: on a first run
  // nobody has confirmed which events this Pi build emits.
  if (entry.event) {
    const d = document.createElement("details");
    const sum = document.createElement("summary");
    sum.textContent = "unrecognised event";
    const pre = document.createElement("pre");
    pre.textContent = JSON.stringify(entry.event, null, 2);
    d.append(sum, pre);
    div.append(d);
  }

  const atBottom = els.transcript.scrollHeight - els.transcript.scrollTop - els.transcript.clientHeight < 80;
  els.transcript.append(div);
  if (atBottom) els.transcript.scrollTop = els.transcript.scrollHeight;
}

/* ------------------------------------------------------------- streaming
   Pi sends assistant text as a run of small deltas. They go into one
   growing bubble; a new bubble per fragment would be unreadable. */
let liveBubble = null;

function streamEvent(p) {
  if (p.start) {
    if (els.empty) els.empty.remove();
    liveBubble = document.createElement("div");
    liveBubble.className = "msg agent streaming";
    els.transcript.append(liveBubble);
    els.transcript.scrollTop = els.transcript.scrollHeight;
    return;
  }
  if (typeof p.delta === "string") {
    if (!liveBubble) streamEvent({ start: true });
    const atBottom =
      els.transcript.scrollHeight - els.transcript.scrollTop - els.transcript.clientHeight < 80;
    liveBubble.textContent += p.delta;
    if (atBottom) els.transcript.scrollTop = els.transcript.scrollHeight;
    return;
  }
  if (typeof p.replace === "string") {
    // text_end is authoritative over the accumulated deltas.
    if (!liveBubble) streamEvent({ start: true });
    liveBubble.textContent = p.replace;
    return;
  }
  if (p.end) {
    if (liveBubble) {
      liveBubble.classList.remove("streaming");
      if (!liveBubble.textContent.trim()) liveBubble.remove();
    }
    liveBubble = null;
    thinkingBubble = null;
    bashBubble = null;
  }
}

/* Reasoning: shown, but never mistaken for something it said. */
let thinkingBubble = null;
function thinkingEvent(p) {
  if (p.end) { thinkingBubble = null; return; }
  if (!thinkingBubble) {
    if (els.empty) els.empty.remove();
    thinkingBubble = document.createElement("div");
    thinkingBubble.className = "msg thinking";
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = "thinking";
    thinkingBubble.append(tag, document.createElement("span"));
    els.transcript.append(thinkingBubble);
  }
  thinkingBubble.lastChild.textContent += p.delta ?? "";
  els.transcript.scrollTop = els.transcript.scrollHeight;
}

/* Tool activity: one row per call, updated in place. */
const toolRows = new Map();
function toolEvent(p) {
  if (els.empty) els.empty.remove();
  const key = p.id || `${p.tool}-${toolRows.size}`;

  if (p.phase === "start") {
    const row = document.createElement("div");
    row.className = "msg tool running";
    row.innerHTML = "";
    const name = document.createElement("span");
    name.className = "tool-name";
    name.textContent = p.tool;
    const detail = document.createElement("span");
    detail.className = "tool-detail";
    detail.textContent = p.detail || "";
    const out = document.createElement("pre");
    out.className = "tool-out";
    row.append(name, detail, out);
    els.transcript.append(row);
    toolRows.set(key, row);
    els.transcript.scrollTop = els.transcript.scrollHeight;
    return;
  }

  const row = toolRows.get(key);
  if (!row) return;

  if (p.phase === "output") {
    row.querySelector(".tool-out").textContent += p.text ?? "";
  } else if (p.phase === "end") {
    row.classList.remove("running");
    row.classList.add(p.ok ? "ok" : "failed");
    const out = row.querySelector(".tool-out");
    if (p.text) out.textContent = String(p.text).slice(0, 4000);
    if (p.ms != null) {
      const ms = document.createElement("span");
      ms.className = "tool-ms";
      ms.textContent = `${p.ms}ms`;
      row.append(ms);
    }
    toolRows.delete(key);
  }
  const atBottom = els.transcript.scrollHeight - els.transcript.scrollTop - els.transcript.clientHeight < 120;
  if (atBottom) els.transcript.scrollTop = els.transcript.scrollHeight;
}

/* Bash output, streamed into one block. */
let bashBubble = null;
function bashEvent(p) {
  if (els.empty) els.empty.remove();
  if (!bashBubble) {
    bashBubble = document.createElement("pre");
    bashBubble.className = "msg bash";
    els.transcript.append(bashBubble);
  }
  bashBubble.textContent += p.delta ?? "";
  els.transcript.scrollTop = els.transcript.scrollHeight;
}

/* ---------------------------------------------------------------- dialogs
   The agent blocks until one of these is answered, so every dialog must
   end in exactly one reply - including when it is dismissed. */
function dialogEvent(p) {
  if (p.clear) {
    document.querySelectorAll(".msg.dialog").forEach((d) => d.remove());
    return;
  }
  if (els.empty) els.empty.remove();

  const box = document.createElement("div");
  box.className = "msg dialog";

  const title = document.createElement("div");
  title.className = "dialog-title";
  title.textContent = p.title || p.method;
  box.append(title);

  if (p.message) {
    const m = document.createElement("div");
    m.className = "dialog-message";
    m.textContent = p.message;
    box.append(m);
  }

  const answer = async (a) => {
    box.querySelectorAll("button, input").forEach((el) => (el.disabled = true));
    box.classList.add("answered");
    await api.answerDialog(p.id, a);
  };

  const row = document.createElement("div");
  row.className = "dialog-actions";

  if (p.method === "confirm") {
    const yes = document.createElement("button");
    yes.textContent = "Yes";
    yes.className = "primary";
    yes.onclick = () => answer({ confirmed: true });
    const no = document.createElement("button");
    no.textContent = "No";
    no.onclick = () => answer({ confirmed: false });
    row.append(yes, no);
  } else if (p.method === "select") {
    for (const opt of p.options || []) {
      const b = document.createElement("button");
      b.textContent = opt;
      b.onclick = () => answer({ value: opt });
      row.append(b);
    }
  } else {
    const field = document.createElement("input");
    field.type = "text";
    field.placeholder = p.placeholder || "";
    field.value = p.prefill || "";
    field.onkeydown = (e) => {
      if (e.key === "Enter") answer({ value: field.value });
    };
    const send = document.createElement("button");
    send.textContent = "Send";
    send.className = "primary";
    send.onclick = () => answer({ value: field.value });
    box.append(field);
    row.append(send);
    setTimeout(() => field.focus(), 0);
  }

  const cancel = document.createElement("button");
  cancel.textContent = "Dismiss";
  cancel.className = "ghost";
  cancel.onclick = () => answer({ cancelled: true });
  row.append(cancel);

  box.append(row);
  els.transcript.append(box);
  els.transcript.scrollTop = els.transcript.scrollHeight;
}

/* ------------------------------------------------------------------- status */

function setStatus(s) {
  if (s && typeof s.statusText === "string" && s.running === undefined) {
    els.sub.textContent = s.statusText;
    return;
  }
  const running = Boolean(s && s.running);
  els.dot.className = `dot ${running ? "live" : "off"}`;
  if (s && s.name) els.name.textContent = s.name;
  const bits = [];
  bits.push(running ? "running" : "stopped");
  if (settings) bits.push(`autonomy: ${settings.autonomy}`);
  if (s && s.root) bits.push(s.root);
  els.sub.textContent = bits.join("  ·  ");
  els.send.disabled = !running;
}

/* ----------------------------------------------------------------- composer */

function autoGrow() {
  els.input.style.height = "auto";
  els.input.style.height = `${Math.min(els.input.scrollHeight, window.innerHeight * 0.4)}px`;
}

async function submit() {
  const text = els.input.value;
  if (!text.trim()) return;
  els.input.value = "";
  autoGrow();
  const res = await api.send(text);
  if (!res.ok) render({ kind: "error", text: `Not sent: ${res.reason}` });
}

els.input.addEventListener("input", autoGrow);
els.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    submit();
  }
});
els.send.addEventListener("click", submit);

/* -------------------------------------------------------------------- panel */

function openPanel(open) {
  els.panel.classList.toggle("open", open);
  els.scrim.classList.toggle("open", open);
  els.panel.setAttribute("aria-hidden", String(!open));
}
$("btnSettings").addEventListener("click", () => openPanel(true));
$("btnClosePanel").addEventListener("click", () => openPanel(false));
els.scrim.addEventListener("click", () => openPanel(false));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") openPanel(false);
});

$("btnRestart").addEventListener("click", async () => {
  render({ kind: "system", text: "Restarting the agent…" });
  await api.restart();
  setStatus(await api.status());
});
$("btnOpenFolder").addEventListener("click", () => api.openAgentFolder());
$("btnCheckUpdates").addEventListener("click", () => api.checkUpdates());
$("btnRepo").addEventListener("click", () => api.openRepo());

/* Bind one control to one setting. `live` controls repaint as you drag. */
function bind(id, key, { numeric = false, live = false, list = false } = {}) {
  const el = $(id);
  const read = () => {
    if (el.type === "checkbox") return el.checked;
    if (numeric) return Number(el.value);
    if (list) return el.value.split(/\s+/).filter(Boolean);
    return el.value;
  };
  const write = (v) => {
    if (el.type === "checkbox") el.checked = Boolean(v);
    else el.value = list ? (v || []).join(" ") : v;
  };
  const commit = async () => {
    settings = await api.setSettings({ [key]: read() });
    paintSettings(settings, { skip: id });
  };
  el.addEventListener(live ? "input" : "change", commit);
  return { write, el };
}

const controls = {
  accentHue: bind("accentHue", "accentHue", { numeric: true, live: true }),
  purpleHue: bind("purpleHue", "purpleHue", { numeric: true, live: true }),
  intensity: bind("intensity", "intensity", { numeric: true, live: true }),
  fontSize: bind("fontSize", "fontSize", { numeric: true, live: true }),
  density: bind("density", "density"),
  autonomy: bind("autonomy", "autonomy"),
  closeToTray: bind("closeToTray", "closeToTray"),
  startMinimized: bind("startMinimized", "startMinimized"),
  launchAtLogin: bind("launchAtLogin", "launchAtLogin"),
  autoUpdate: bind("autoUpdate", "autoUpdate"),
  agentRoot: bind("agentRoot", "agentRoot"),
  piCommand: bind("piCommand", "piCommand"),
  piArgs: bind("piArgs", "piArgs", { list: true }),
};

/** Reflect settings into the controls. `skip` avoids fighting the control
 *  the user is actively dragging. */
function paintSettings(s, { skip } = {}) {
  for (const [id, c] of Object.entries(controls)) {
    if (id !== skip) c.write(s[id]);
  }
  $("outAccent").textContent = `${s.accentHue}°`;
  $("outPurple").textContent = `${s.purpleHue}°`;
  $("outIntensity").textContent = `${s.intensity}%`;
  $("outFont").textContent = `${s.fontSize}px`;
  els.autonomyHint.textContent = AUTONOMY_HINT[s.autonomy] || "";
  setStatus({ running: !els.send.disabled, name: els.name.textContent });
}

/* --------------------------------------------------------------------- boot */

(async function boot() {
  settings = await api.getSettings();
  const status = await api.status();

  // Ask the main process for the computed tokens via a settings round-trip:
  // setSettings returns the normalized object, and the theme is derived from
  // it in one place only.
  applyThemeFor(settings);
  paintSettings(settings);
  setStatus(status);

  els.versionLine.textContent = status.packaged
    ? `Version ${status.version} · updates from GitHub Releases`
    : `Version ${status.version} · development build, updates disabled`;

  for (const entry of await api.transcript()) render(entry);

  api.onEvent(render);
  api.onStream(streamEvent);
  api.onThinking(thinkingEvent);
  api.onTool(toolEvent);
  api.onBash(bashEvent);
  api.onDialog(dialogEvent);
  api.onStatus((s) => setStatus(s));
  api.onSettings((s) => {
    settings = s;
    applyThemeFor(s);
    paintSettings(s);
  });

  autoGrow();
  els.input.focus();
})();

/* The renderer mirrors themeTokens() rather than importing it: the preload
   surface stays minimal, and the formula lives in one tested module which
   the main process uses for the window background and tray colour. Keep the
   two in step — the swatch strip makes a drift obvious at a glance. */
function applyThemeFor(s) {
  const sat = (base) => Math.round((base * s.intensity) / 72);
  const p = s.purpleHue, a = s.accentHue;
  const pad = s.density === "compact" ? 8 : s.density === "roomy" ? 20 : 13;
  applyTheme({
    "--bg": hsl(p, sat(38), 4), "--bg-elev": hsl(p, sat(32), 7),
    "--surface": hsl(p, sat(28), 10), "--surface-hi": hsl(p, sat(26), 14),
    "--border": hsl(p, sat(30), 22),
    "--accent": hsl(a, sat(78), 46), "--accent-hi": hsl(a, sat(82), 56),
    "--purple": hsl(p, sat(70), 62),
    "--text": hsl(p, 18, 94), "--text-dim": hsl(p, 14, 68), "--text-faint": hsl(p, 12, 50),
    "--ok": hsl(152, sat(55), 52), "--warn": hsl(38, sat(80), 56),
    "--pad": `${pad}px`, "--gap": `${Math.round(pad * 0.7)}px`,
    "--radius": s.density === "compact" ? "6px" : "10px",
    "--font-size": `${s.fontSize}px`,
    "--line": s.density === "roomy" ? "1.75" : "1.6",
  });
}
function hsl(h, s, l) { return `hsl(${h} ${s}% ${l}%)`; }
