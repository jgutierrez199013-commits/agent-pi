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
  if (p.end) {
    if (liveBubble) {
      liveBubble.classList.remove("streaming");
      // An empty run leaves nothing worth keeping on screen.
      if (!liveBubble.textContent.trim()) liveBubble.remove();
    }
    liveBubble = null;
  }
}

/* ------------------------------------------------------------------- status */

function setStatus(s) {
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
