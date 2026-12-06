/* Agent Pi — renderer.
   No framework and no bundler: the UI is small enough that neither pays
   for itself, and it keeps the CSP strict (script-src 'self').

   Two agents run at once, each in its own process. Every event arrives
   tagged with the agent it came from and goes into that agent's own
   view: its own pane, its own scroll position, its own streaming bubble.
   Nothing is shared between them except the window. */

const api = window.agentPi;
const $ = (id) => document.getElementById(id);

const els = {
  tabs: $("tabs"), panes: $("panes"),
  input: $("input"), send: $("btnSend"),
  dot: $("statusDot"), name: $("agentName"), sub: $("agentSub"),
  panel: $("panel"), scrim: $("scrim"),
  swatches: $("swatches"), autonomyHint: $("autonomyHint"),
  versionLine: $("versionLine"), rosterLine: $("rosterLine"),
};

let settings = null;
/** soul -> view. One per agent. */
const views = new Map();
let active = null;

/* ------------------------------------------------------------------- views */

function viewFor(soul) {
  return views.get(soul || active) ?? null;
}

/** The view a stray event belongs to, creating nothing if it is unknown. */
function routed(p) {
  return p && p.agent ? views.get(p.agent) ?? null : viewFor(active);
}

function makeView(st) {
  const pane = document.createElement("main");
  pane.className = "transcript";
  pane.id = `pane-${st.agent}`;
  pane.setAttribute("role", "tabpanel");
  pane.setAttribute("aria-live", "polite");

  const empty = document.createElement("div");
  empty.className = "empty";
  const h = document.createElement("h1");
  h.textContent = st.name || st.label;
  const sub = document.createElement("p");
  sub.textContent = st.name
    ? "Nothing yet this session."
    : "No name yet. It picks one before anything else.";
  empty.append(h, sub);
  pane.append(empty);
  els.panes.append(pane);

  const tab = document.createElement("button");
  tab.className = "tab";
  tab.id = `tab-${st.agent}`;
  tab.setAttribute("role", "tab");
  const tdot = document.createElement("span");
  tdot.className = "dot off";
  const tname = document.createElement("span");
  tname.className = "tab-name";
  const badge = document.createElement("span");
  badge.className = "badge";
  tab.append(tdot, tname, badge);
  tab.onclick = () => activate(st.agent);
  els.tabs.append(tab);

  const view = {
    agent: st.agent, st, pane, tab, tdot, tname, badge, empty,
    liveBubble: null, thinkingBubble: null, bashBubble: null,
    toolRows: new Map(), unread: 0, blocked: false, loaded: false,
  };
  views.set(st.agent, view);
  return view;
}

/** Tabs and panes follow the roster, so a third agent needs no HTML. */
function syncViews(list) {
  for (const st of list) {
    const v = views.get(st.agent);
    if (v) { v.st = st; } else { makeView(st); }
  }
  for (const [soul, v] of views) {
    if (!list.some((st) => st.agent === soul)) {
      v.pane.remove();
      v.tab.remove();
      views.delete(soul);
    }
  }
  for (const v of views.values()) paintTab(v);
  if (!active || !views.has(active)) {
    const first = list[0];
    if (first) activate(first.agent);
  }
  els.rosterLine.textContent = list
    .map((a) => `${a.name || a.label}${a.ownsRooms ? " (rooms)" : ""}`)
    .join("  ·  ");
}

function paintTab(v) {
  const st = v.st;
  v.tname.textContent = st.name || st.label;
  v.tdot.className = `dot ${st.running ? "live" : "off"}`;
  v.tab.classList.toggle("active", v.agent === active);
  v.tab.classList.toggle("blocked", v.blocked);
  v.tab.setAttribute("aria-selected", String(v.agent === active));
  v.tab.title = st.ownsRooms
    ? `${st.name || st.label} — posts in the rooms`
    : `${st.name || st.label}`;
  if (v.blocked) {
    v.badge.textContent = "!";
    v.badge.hidden = false;
  } else if (v.unread > 0 && v.agent !== active) {
    v.badge.textContent = String(Math.min(v.unread, 99));
    v.badge.hidden = false;
  } else {
    v.badge.hidden = true;
  }
  // Each agent carries its own accent, a fixed offset from the configured
  // one, so the two are told apart at a glance without either leaving the
  // palette.
  if (settings) {
    const hue = ((settings.accentHue + (st.hueShift || 0)) % 360 + 360) % 360;
    const sat = Math.round((78 * settings.intensity) / 72);
    const accent = `hsl(${hue} ${sat}% 46%)`;
    const hi = `hsl(${hue} ${Math.round((82 * settings.intensity) / 72)}% 56%)`;
    v.tab.style.setProperty("--agent-accent", accent);
    v.pane.style.setProperty("--accent", accent);
    v.pane.style.setProperty("--accent-hi", hi);
  }
}

async function activate(soul) {
  const v = views.get(soul);
  if (!v) return;
  active = soul;
  for (const other of views.values()) {
    other.pane.classList.toggle("shown", other === v);
  }
  v.unread = 0;
  // Transcripts load the first time a tab is opened, not on boot: the
  // other agent may have been talking for an hour before it is looked at.
  if (!v.loaded) {
    v.loaded = true;
    for (const entry of await api.transcript(soul)) render(v, entry, { quiet: true });
  }
  for (const other of views.values()) paintTab(other);
  paintStatus(v);
  els.input.placeholder = `Say something to ${v.st.name || v.st.label}…  (Enter to send)`;
  els.input.focus();
  v.pane.scrollTop = v.pane.scrollHeight;
}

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
  none: "Every change an agent makes to itself becomes a pull request for you to read.",
  own: "Soul, heart, goals, memory engine and an agent's own new tools land once the tests pass. Structural code waits for you.",
  all: "Anything above the floor lands once the tests pass, including the gate and the forge. The suite is the only thing between a bad idea and main.",
};

/* ---------------------------------------------------------------- transcript */

function atBottom(pane, slack = 80) {
  return pane.scrollHeight - pane.scrollTop - pane.clientHeight < slack;
}

function append(v, node, slack) {
  if (v.empty && v.empty.parentNode) { v.empty.remove(); v.empty = null; }
  const stick = atBottom(v.pane, slack);
  v.pane.append(node);
  if (stick) v.pane.scrollTop = v.pane.scrollHeight;
}

function bumpUnread(v) {
  if (v.agent !== active) { v.unread += 1; paintTab(v); }
}

function render(v, entry, { quiet = false } = {}) {
  const div = document.createElement("div");
  div.className = `msg ${entry.kind}`;

  if (entry.text) div.textContent = entry.text;

  // An unrecognised event shape is shown, not swallowed: nobody has
  // confirmed which events every Pi build emits.
  if (entry.event) {
    const d = document.createElement("details");
    const sum = document.createElement("summary");
    sum.textContent = "unrecognised event";
    const pre = document.createElement("pre");
    pre.textContent = JSON.stringify(entry.event, null, 2);
    d.append(sum, pre);
    div.append(d);
  }

  append(v, div);
  if (!quiet && entry.kind !== "user") bumpUnread(v);
}

/* ------------------------------------------------------------- streaming
   Pi sends assistant text as a run of small deltas. They go into one
   growing bubble; a new bubble per fragment would be unreadable. */

function streamEvent(v, p) {
  if (p.start) {
    v.liveBubble = document.createElement("div");
    v.liveBubble.className = "msg agent streaming";
    append(v, v.liveBubble);
    return;
  }
  if (typeof p.delta === "string") {
    if (!v.liveBubble) streamEvent(v, { start: true });
    const stick = atBottom(v.pane);
    v.liveBubble.textContent += p.delta;
    if (stick) v.pane.scrollTop = v.pane.scrollHeight;
    bumpUnread(v);
    return;
  }
  if (typeof p.replace === "string") {
    // text_end is authoritative over the accumulated deltas.
    if (!v.liveBubble) streamEvent(v, { start: true });
    v.liveBubble.textContent = p.replace;
    return;
  }
  if (p.end) {
    if (v.liveBubble) {
      v.liveBubble.classList.remove("streaming");
      if (!v.liveBubble.textContent.trim()) v.liveBubble.remove();
    }
    v.liveBubble = null;
    v.thinkingBubble = null;
    v.bashBubble = null;
  }
}

/* Reasoning: shown, but never mistaken for something it said. */
function thinkingEvent(v, p) {
  if (p.end) { v.thinkingBubble = null; return; }
  if (!v.thinkingBubble) {
    v.thinkingBubble = document.createElement("div");
    v.thinkingBubble.className = "msg thinking";
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = "thinking";
    v.thinkingBubble.append(tag, document.createElement("span"));
    append(v, v.thinkingBubble);
  }
  v.thinkingBubble.lastChild.textContent += p.delta ?? "";
  if (atBottom(v.pane)) v.pane.scrollTop = v.pane.scrollHeight;
}

/* Tool activity: one row per call, updated in place. */
function toolEvent(v, p) {
  const key = p.id || `${p.tool}-${v.toolRows.size}`;

  if (p.phase === "start") {
    const row = document.createElement("div");
    row.className = "msg tool running";
    const name = document.createElement("span");
    name.className = "tool-name";
    name.textContent = p.tool;
    const detail = document.createElement("span");
    detail.className = "tool-detail";
    detail.textContent = p.detail || "";
    const out = document.createElement("pre");
    out.className = "tool-out";
    row.append(name, detail, out);
    append(v, row);
    v.toolRows.set(key, row);
    return;
  }

  const row = v.toolRows.get(key);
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
    v.toolRows.delete(key);
  }
  if (atBottom(v.pane, 120)) v.pane.scrollTop = v.pane.scrollHeight;
}

/* Bash output, streamed into one block. */
function bashEvent(v, p) {
  if (!v.bashBubble) {
    v.bashBubble = document.createElement("pre");
    v.bashBubble.className = "msg bash";
    append(v, v.bashBubble);
  }
  v.bashBubble.textContent += p.delta ?? "";
  if (atBottom(v.pane)) v.pane.scrollTop = v.pane.scrollHeight;
}

/* ---------------------------------------------------------------- dialogs
   The agent blocks until one of these is answered, so every dialog must
   end in exactly one reply — including when it is dismissed. With two
   agents running, a dialog on a tab you are not looking at would stall
   that agent silently, so its tab is marked until it is answered. */
function dialogEvent(v, p) {
  if (p.clear) {
    v.pane.querySelectorAll(".msg.dialog").forEach((d) => d.remove());
    v.blocked = false;
    paintTab(v);
    return;
  }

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
    v.blocked = false;
    paintTab(v);
    await api.answerDialog(v.agent, p.id, a);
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
    const go = document.createElement("button");
    go.textContent = "Send";
    go.className = "primary";
    go.onclick = () => answer({ value: field.value });
    box.append(field);
    row.append(go);
    if (v.agent === active) setTimeout(() => field.focus(), 0);
  }

  const cancel = document.createElement("button");
  cancel.textContent = "Dismiss";
  cancel.className = "ghost";
  cancel.onclick = () => answer({ cancelled: true });
  row.append(cancel);

  box.append(row);
  append(v, box);
  v.blocked = true;
  paintTab(v);
}

/* ------------------------------------------------------------------- status */

function statusEvent(p) {
  const v = views.get(p.agent);
  if (!v) return;
  // A setStatus line is a partial update: it says nothing about running.
  if (typeof p.statusText === "string" && p.running === undefined) {
    v.st = { ...v.st, statusText: p.statusText };
  } else {
    v.st = { ...v.st, ...p };
  }
  paintTab(v);
  if (v.agent === active) paintStatus(v);
}

function paintStatus(v) {
  const st = v.st;
  els.dot.className = `dot ${st.running ? "live" : "off"}`;
  els.name.textContent = st.name || st.label;
  const bits = [st.running ? "running" : "stopped"];
  if (st.statusText) bits.push(st.statusText);
  if (settings) bits.push(`autonomy: ${settings.autonomy}`);
  if (st.ownsRooms) bits.push("rooms");
  els.sub.textContent = bits.join("  ·  ");
  els.send.disabled = !st.running;
}

/* ----------------------------------------------------------------- composer */

function autoGrow() {
  els.input.style.height = "auto";
  els.input.style.height = `${Math.min(els.input.scrollHeight, window.innerHeight * 0.4)}px`;
}

async function submit() {
  const text = els.input.value;
  const v = viewFor(active);
  if (!text.trim() || !v) return;
  els.input.value = "";
  autoGrow();
  const res = await api.send(v.agent, text);
  if (!res.ok) render(v, { kind: "error", text: `Not sent: ${res.reason}` }, { quiet: true });
}

els.input.addEventListener("input", autoGrow);
els.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    submit();
  }
});
els.send.addEventListener("click", submit);

/* Ctrl+Tab cycles agents, because reaching for the mouse to answer the
   other one gets old fast. */
document.addEventListener("keydown", (e) => {
  if (e.key === "Tab" && e.ctrlKey) {
    e.preventDefault();
    const order = [...views.keys()];
    if (order.length < 2) return;
    const i = order.indexOf(active);
    activate(order[(i + (e.shiftKey ? -1 : 1) + order.length) % order.length]);
  }
});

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
  const v = viewFor(active);
  if (!v) return;
  render(v, { kind: "system", text: `Restarting ${v.st.name || v.st.label}…` }, { quiet: true });
  await api.restart(v.agent);
});
$("btnRestartAll").addEventListener("click", async () => {
  await api.restartAll();
  syncViews((await api.agents()).agents);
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
  applyThemeFor(s);
  for (const v of views.values()) paintTab(v);
}

/* --------------------------------------------------------------------- boot */

(async function boot() {
  settings = await api.getSettings();
  applyThemeFor(settings);
  paintSettings(settings);

  const info = await api.agents();
  syncViews(info.agents);

  els.versionLine.textContent = info.packaged
    ? `Version ${info.version} · updates from GitHub Releases`
    : `Version ${info.version} · development build, updates disabled`;

  for (const n of await api.notices()) noticeEvent(n);

  api.onEvent((p) => { const v = routed(p); if (v) render(v, p); });
  api.onStream((p) => { const v = routed(p); if (v) streamEvent(v, p); });
  api.onThinking((p) => { const v = routed(p); if (v) thinkingEvent(v, p); });
  api.onTool((p) => { const v = routed(p); if (v) toolEvent(v, p); });
  api.onBash((p) => { const v = routed(p); if (v) bashEvent(v, p); });
  api.onDialog((p) => { const v = routed(p); if (v) dialogEvent(v, p); });
  api.onStatus(statusEvent);
  api.onRoster((p) => syncViews(p.agents));
  api.onNotice(noticeEvent);
  api.onSettings((s) => { settings = s; paintSettings(s); });

  autoGrow();
})();

/* App-level notices — updates, updater failures — belong to the window
   rather than to either agent, so they land in whichever pane is open
   instead of being attributed to something an agent said. */
function noticeEvent(entry) {
  const v = viewFor(active);
  if (!v) return;
  const div = document.createElement("div");
  div.className = "msg app";
  div.textContent = entry.text || "";
  append(v, div);
}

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
