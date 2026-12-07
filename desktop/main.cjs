/**
 * Agent Pi desktop — main process.
 *
 * The exe is a shell and an updater. It is not the agent.
 *
 * The agent is the git checkout it drives, and that separation is load
 * bearing: the agent commits its own soul files and rewrites its own
 * source, which cannot happen inside an installed app directory under
 * Program Files. So the app keeps the agent's repo in a writable
 * workspace, and the two update by different routes — the exe through
 * electron-updater, the agent through its own commits and `git pull`.
 *
 * CommonJS with dynamic import for the .mjs modules: that combination
 * loads on every Electron version that matters, where ESM in the main
 * process and TypeScript stripping both have caveats.
 */
const { app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage, dialog } = require("electron");
const { spawn } = require("node:child_process");
const { existsSync, readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const { join, dirname } = require("node:path");
const { homedir } = require("node:os");
const { pathToFileURL } = require("node:url");

const REPO = "jgutierrez199013-commits/agent-pi";

let win = null;
let tray = null;
let mods = null;
let settings = null;
let quitting = false;

/**
 * One live agent. Each has its own child process, its own framing reader,
 * its own transcript and its own streaming state.
 *
 * This used to be four module-level variables and a single spawn, which
 * meant a second agent could only ever be a persona swap: put Shelly in
 * and the other one was gone. Keyed by soul name, they run at once.
 */
const sessions = new Map();
const MAX_TRANSCRIPT = 600;

/** The roster, read from the agent checkout. See src/agents/roster.ts. */
let roster = [];

/**
 * App-level notices: updates, updater failures, handled background
 * errors. These belong to the application rather than to either agent,
 * so they are not written into an agent's transcript — putting "update
 * ready" in the middle of Shelly's turn reads as something she said.
 */
const appLog = [];

function announce(entry) {
  appLog.push(entry);
  if (appLog.length > 100) appLog.splice(0, appLog.length - 100);
  send("app:notice", entry);
}

function newSession(def) {
  return {
    def,
    soul: def.soul,
    child: null,
    reader: null,
    transcript: [],
    streaming: null,
    name: null,
    status: "stopped",
    statusText: "",
    /** Unanswered dialog ids, so a dying process cannot leave the UI stuck. */
    dialogs: new Set(),
  };
}

function sessionFor(soul) {
  return sessions.get(soul) ?? null;
}

/** The agent a UI call means when it did not say. */
function defaultSoul() {
  const first = roster.find((a) => a.autostart) ?? roster[0];
  return first ? first.soul : "pi";
}

// ------------------------------------------------------------------ settings

function settingsPath() {
  return join(app.getPath("userData"), "settings.json");
}

function loadSettings() {
  let raw = {};
  try {
    raw = JSON.parse(readFileSync(settingsPath(), "utf8"));
  } catch {
    /* first run, or unreadable: defaults */
  }
  return mods.settings.normalizeSettings(raw);
}

function saveSettings(next) {
  settings = mods.settings.normalizeSettings(next);
  try {
    mkdirSync(dirname(settingsPath()), { recursive: true });
    writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), "utf8");
  } catch (err) {
    console.error("could not save settings:", err.message);
  }
  return settings;
}

/**
 * Where the agent's own checkout lives.
 *
 * Explicit setting first; then a sibling of the app in development; then
 * a writable folder in the user's home. Never inside the installed app
 * directory — the agent has to be able to commit here.
 */
/** A file that is usually absent. Missing or unreadable is not an error. */
function readMaybe(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function resolveAgentRoot() {
  // 1. An explicit setting always wins.
  if (settings.agentRoot && existsSync(join(settings.agentRoot, "package.json"))) {
    return settings.agentRoot;
  }
  // 2. The environment, so an existing checkout can be pointed at without
  //    opening the settings panel first. Applies to the packaged app too.
  const fromEnv = process.env.AGENT_PI_SELF_ROOT;
  if (fromEnv && existsSync(join(fromEnv, "package.json"))) return fromEnv;
  // 3. Running from source: the repo beside desktop/.
  const dev = join(__dirname, "..");
  if (!app.isPackaged && existsSync(join(dev, "package.json"))) return dev;
  // 4. Otherwise a writable spot in home, cloned on first run.
  return join(homedir(), "agent-pi");
}

function agentReady(root) {
  return existsSync(join(root, "package.json")) && existsSync(join(root, "pi", "index.ts"));
}

/**
 * The name the agent chose for itself, for the titlebar.
 *
 * Uses the same parser as the extension (src/soul/name.mjs). It was a
 * duplicate once and drifted within hours: this read the first markdown
 * heading, the agent titled its file "# identity" and stated the name
 * below it, and the window spent the evening calling it "identity".
 */
function chosenName(root, soul) {
  try {
    const body = readFileSync(join(root, "souls", soul, "identity.md"), "utf8");
    return mods.name.parseChosenName(body);
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------- the agent

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/** Every renderer message carries its agent, because two are talking. */
function sendFor(sess, channel, payload) {
  send(channel, { agent: sess.soul, ...payload });
}

function record(sess, entry, { silent = false } = {}) {
  sess.transcript.push(entry);
  if (sess.transcript.length > MAX_TRANSCRIPT) {
    sess.transcript.splice(0, sess.transcript.length - MAX_TRANSCRIPT);
  }
  // A streamed message is already on screen; replaying it would double it.
  if (!silent) sendFor(sess, "agent:event", entry);
}

/** Status for one agent, in the shape the renderer paints a tab from. */
function statusOf(sess, root) {
  return {
    agent: sess.soul,
    label: sess.def.label,
    hueShift: sess.def.hueShift,
    ownsRooms: sess.def.ownsRooms,
    running: Boolean(sess.child),
    name: sess.name,
    statusText: sess.statusText,
    root: root ?? null,
  };
}

function pushStatus(sess, root) {
  send("agent:status", statusOf(sess, root ?? resolveAgentRoot()));
}

/** Build the session list from the roster, keeping any that are running. */
function syncRoster(root) {
  roster = mods.roster.readRoster(root);
  for (const def of roster) {
    const existing = sessions.get(def.soul);
    if (existing) existing.def = def;
    else sessions.set(def.soul, newSession(def));
  }
  // An agent dropped from agents.json stops, but only once it is idle:
  // killing a running agent because a file changed would lose its turn.
  for (const [soul, sess] of sessions) {
    if (!roster.some((a) => a.soul === soul) && !sess.child) sessions.delete(soul);
  }
  return roster;
}

function startAll() {
  const root = resolveAgentRoot();
  if (!agentReady(root)) {
    cloneThenStart(root);
    return;
  }
  syncRoster(root);
  send("agents:roster", { agents: [...sessions.values()].map((x) => statusOf(x, root)) });
  for (const sess of sessions.values()) {
    if (sess.def.autostart) startAgent(sess.soul);
  }
}

/**
 * Clone the agent's own checkout if it is missing. A real clone, not a
 * copy out of the bundle: that is what gives it a remote to pull from
 * and a history for its soul diffs to land in.
 */
function cloneThenStart(root) {
  const first = sessions.values().next().value ?? newSession(roster[0] ?? { soul: "pi", label: "Agent", hueShift: 0, ownsRooms: false, autostart: true });
  if (!sessions.size) sessions.set(first.soul, first);
  record(first, { kind: "system", text: `No agent checkout at ${root} - cloning ${REPO}...` });
  const cloned = spawn("git", ["clone", `https://github.com/${REPO}`, root], {
    windowsHide: true,
    shell: process.platform === "win32",
  });
  let err = "";
  cloned.stderr?.setEncoding("utf8");
  cloned.stderr?.on("data", (d) => (err += d));
  cloned.on("exit", (code) => {
    if (code === 0 && agentReady(root)) {
      record(first, { kind: "system", text: "Cloned. Starting the agents." });
      startAll();
    } else {
      record(first, {
        kind: "error",
        text:
          `Could not clone the agent (git exit ${code}).\n${err.trim().slice(0, 600)}\n\n` +
          `Either run this once in a terminal:\n  git clone https://github.com/${REPO} "${root}"\n` +
          `or point Settings -> Agent folder at a copy you already have.`,
      });
    }
  });
  cloned.on("error", (e) =>
    record(first, { kind: "error", text: `git not found on PATH (${e.message}). Install Git, or clone the agent manually.` }),
  );
}

function startAgent(soul) {
  const sess = sessionFor(soul);
  if (!sess || sess.child) return;
  const root = resolveAgentRoot();
  if (!agentReady(root)) {
    cloneThenStart(root);
    return;
  }

  sess.reader = new mods.protocol.NdjsonReader();
  sess.name = chosenName(root, sess.soul);
  const env = {
    ...process.env,
    AGENT_PI_SELF_ROOT: root,
    AGENT_PI_SELF_COMMIT: settings.autonomy,
    // Which soul this process is. One value per process is what makes two
    // agents possible: the extension reads it for its soul directory, its
    // mailbox identity and whether it owns the rooms.
    AGENT_PI_SOUL: sess.soul,
    // Memory and journal belong with the user's data, not in the app
    // bundle, so an app update never disturbs them. Both agents share one
    // database file on purpose: the mailbox table is what they talk
    // through, and it has to be one table.
    //
    // Sharing the FILE is not sharing the MEMORY. Episodes and facts are
    // tagged by soul and recall is filtered to the agent asking, because
    // Shelly recalling Keel's debugging sessions is the same context
    // noise as tool output in memory, and it blurs whose voice is whose.
    // That correction was Keel's, not mine - this comment used to claim
    // cross-reading as a feature.
    AGENT_PI_HOME: join(app.getPath("userData"), "agent"),
    // Relay credentials, if the phone relay is set up. Same pattern as
    // owner.local.md and souls/*/keys.json: a gitignored local file read
    // at runtime, so the public repository carries the machinery and the
    // machine carries the secret. Absent, the relay faculty simply does
    // not register itself.
    ...mods.localenv.pickEnv(readMaybe(join(root, "relay.local.json")), mods.localenv.RELAY_KEYS),
  };

  try {
    sess.child = spawn(settings.piCommand, settings.piArgs, {
      cwd: root,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: process.platform === "win32",
    });
  } catch (err) {
    record(sess, { kind: "error", text: `Could not start "${settings.piCommand}": ${err.message}` });
    sess.child = null;
    return;
  }

  pushStatus(sess, root);

  sess.child.stdout.setEncoding("utf8");
  sess.child.stdout.on("data", (chunk) => {
    for (const ev of sess.reader.push(chunk)) handleEvent(sess, ev);
  });

  sess.child.stderr.setEncoding("utf8");
  sess.child.stderr.on("data", (chunk) => {
    const t = chunk.trim();
    if (t) record(sess, { kind: "stderr", text: t });
  });

  sess.child.on("error", (err) => {
    record(sess, { kind: "error", text: `${settings.piCommand}: ${err.message}` });
  });

  sess.child.on("exit", (code, signal) => {
    if (sess.reader) for (const ev of sess.reader.flush()) handleEvent(sess, ev);
    if (sess.streaming !== null) {
      record(sess, { kind: "agent", text: sess.streaming }, { silent: true });
      sess.streaming = null;
      sendFor(sess, "agent:stream", { end: true, event: "exit" });
    }
    sess.child = null;
    sess.reader = null;
    sess.dialogs.clear();
    sess.statusText = "";
    pushStatus(sess);
    sendFor(sess, "agent:dialog", { clear: true });
    if (!quitting) {
      record(sess, {
        kind: "system",
        text: `Exited (${signal ?? `code ${code}`}). Restart from the tab menu or the tray.`,
      });
    }
    buildTray();
  });
}

function handleEvent(sess, ev) {
  if (ev.type === "overflow") {
    record(sess, { kind: "system", text: `Dropped an oversized message (${ev.dropped} bytes).` });
    return;
  }
  if (ev.type === "raw") {
    record(sess, { kind: "raw", text: ev.line });
    return;
  }

  const c = mods.protocol.classifyEvent(ev.value);

  switch (c.kind) {
    case "silent":
      return;

    // Assistant prose, streamed as fragments into one growing bubble.
    case "delta":
      if (sess.streaming === null) {
        sess.streaming = "";
        sendFor(sess, "agent:stream", { start: true });
      }
      sess.streaming += c.text;
      sendFor(sess, "agent:stream", { delta: c.text });
      return;

    // text_end is authoritative: it replaces whatever the deltas built.
    case "text_final":
      sess.streaming = c.text;
      sendFor(sess, "agent:stream", { replace: c.text });
      return;

    // Reasoning is shown, but kept visually distinct from speech.
    case "thinking":
      sendFor(sess, "agent:thinking", { delta: c.text });
      return;
    case "thinking_end":
      sendFor(sess, "agent:thinking", { end: true });
      return;

    case "tool_start":
      sendFor(sess, "agent:tool", { phase: "start", id: c.id, tool: c.tool, detail: c.detail });
      return;
    case "tool_output":
      sendFor(sess, "agent:tool", { phase: "output", id: c.id, tool: c.tool, text: c.text });
      return;
    case "tool_end":
      sendFor(sess, "agent:tool", { phase: "end", id: c.id, tool: c.tool, ok: c.ok, text: c.text, ms: c.ms });
      return;

    case "bash":
      sendFor(sess, "agent:bash", { delta: c.text });
      return;

    case "notice":
      record(sess, { kind: "system", text: c.text });
      return;

    // Fire-and-forget extension UI: notify, setStatus, setWidget, setTitle.
    case "ui_notice":
      if (c.method === "setStatus") {
        sess.statusText = c.text ?? "";
        send("agent:status", { agent: sess.soul, statusText: sess.statusText });
      } else if (c.method === "setWidget") {
        if (c.widgetLines && c.widgetLines.length) {
          record(sess, { kind: "system", text: c.widgetLines.join("\n") });
        }
      } else if (c.text) {
        record(sess, { kind: c.level === "error" ? "error" : "system", text: c.text });
      }
      return;

    // Dialogs BLOCK the agent until answered. If there is no window to
    // ask, cancel immediately rather than leaving it waiting forever.
    case "ui_dialog":
      if (!win || win.isDestroyed()) {
        answerDialog(sess.soul, c.id, { cancelled: true });
        record(sess, { kind: "system", text: `Auto-cancelled a ${c.method} dialog: no window open.` });
        return;
      }
      sess.dialogs.add(c.id);
      record(sess, { kind: "system", text: `Waiting on you: ${c.title || c.method}` }, { silent: true });
      sendFor(sess, "agent:dialog", c);
      return;

    case "error":
      record(sess, { kind: "error", text: c.text });
      return;

    case "terminal":
      if (sess.streaming !== null) {
        record(sess, { kind: "agent", text: sess.streaming }, { silent: true });
        sess.streaming = null;
      }
      sendFor(sess, "agent:stream", { end: true, event: c.event });
      // It may have renamed itself mid-turn; the tab should follow.
      {
        const fresh = chosenName(resolveAgentRoot(), sess.soul);
        if (fresh && fresh !== sess.name) {
          sess.name = fresh;
          pushStatus(sess);
          buildTray();
        }
      }
      return;

    case "response":
      if (!c.ok) record(sess, { kind: "error", text: `${c.command || "command"} failed: ${c.detail}` });
      return;

    case "text":
      record(sess, { kind: "agent", text: c.text });
      return;

    default:
      // Named, not just "unrecognised": the type is what makes the gap
      // findable, and it is how the remaining vocabulary gets closed.
      record(sess, { kind: "raw", text: `[${c.type}]`, event: ev.value });
      return;
  }
}

/** Reply to an extension_ui_request. Exactly one reply per dialog. */
function answerDialog(soul, id, answer) {
  const sess = sessionFor(soul);
  if (!sess || !sess.child || !id) return false;
  try {
    sess.child.stdin.write(mods.protocol.uiResponse(id, answer));
    sess.dialogs.delete(id);
    return true;
  } catch (err) {
    console.error(`failed to answer dialog ${id} for ${soul}: ${err.message}`);
    return false;
  }
}

function stopAgent(soul) {
  const sess = sessionFor(soul);
  if (!sess || !sess.child) return;
  const child = sess.child;
  sess.child = null;
  try {
    child.stdin.end();
    child.kill();
  } catch {
    /* already gone */
  }
}

function stopAll() {
  for (const soul of sessions.keys()) stopAgent(soul);
}

// -------------------------------------------------------------------- window

function createWindow() {
  const theme = mods.settings.themeTokens(settings);
  win = new BrowserWindow({
    width: 1060,
    height: 760,
    minWidth: 420,
    minHeight: 320,
    show: false,
    backgroundColor: theme["--bg"],
    autoHideMenuBar: true,
    titleBarStyle: process.platform === "win32" ? "hidden" : "default",
    ...(process.platform === "win32"
      ? {
          titleBarOverlay: { color: theme["--bg-elev"], symbolColor: theme["--text-dim"], height: 36 },
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.loadFile(join(__dirname, "renderer", "index.html"));

  win.once("ready-to-show", () => {
    if (!settings.startMinimized) win.show();
  });

  // Closing hides the window and leaves the agent running. That is the
  // point of a background agent: it keeps working while nobody watches.
  win.on("close", (e) => {
    if (!quitting && settings.closeToTray) {
      e.preventDefault();
      win.hide();
    }
  });

  // External links open in the real browser, never in the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
}

function trayIcon() {
  // A 16x16 dot in the accent colour, drawn as a data URL so the app has
  // no binary asset to keep in sync with the theme.
  const c = settings ? mods.settings.themeTokens(settings)["--accent"] : "#b3123c";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6" fill="${c}"/></svg>`;
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
}

function buildTray() {
  if (tray) tray.destroy();
  tray = new Tray(trayIcon());
  const live = [...sessions.values()].filter((x) => x.child);
  tray.setToolTip(
    live.length
      ? `Agent Pi - ${live.map((x) => x.name || x.def.label).join(", ")} running`
      : "Agent Pi - stopped",
  );
  const menu = Menu.buildFromTemplate([
    { label: win && win.isVisible() ? "Hide window" : "Show window", click: toggleWindow },
    { type: "separator" },
    {
      label: `Autonomy: ${settings.autonomy}`,
      submenu: ["none", "own", "all"].map((level) => ({
        label: level,
        type: "radio",
        checked: settings.autonomy === level,
        click: () => {
          saveSettings({ ...settings, autonomy: level });
          send("settings:changed", settings);
          buildTray();
          for (const sess of sessions.values()) {
            record(sess, { kind: "system", text: `Autonomy set to "${level}". Restart to apply.` });
          }
        },
      })),
    },
    { type: "separator" },
    ...[...sessions.values()].map((sess) => ({
      label: `${sess.name || sess.def.label}: ${sess.child ? "restart" : "start"}`,
      click: () => {
        stopAgent(sess.soul);
        startAgent(sess.soul);
        buildTray();
      },
    })),
    { type: "separator" },
    { label: "Check for updates", click: () => checkForUpdates(true) },
    { label: "Open agent folder", click: () => shell.openPath(resolveAgentRoot()) },
    { type: "separator" },
    { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
  tray.on("click", toggleWindow);
}

function toggleWindow() {
  if (!win || win.isDestroyed()) {
    createWindow();
    return;
  }
  if (win.isVisible() && !win.isMinimized()) win.hide();
  else {
    win.show();
    win.focus();
  }
  buildTray();
}

// -------------------------------------------------------------------- updates

let updater = null;

function checkForUpdates(interactive) {
  if (!app.isPackaged) {
    if (interactive) announce({ kind: "system", text: "Updates only apply to the installed build." });
    return;
  }
  if (!settings.autoUpdate && !interactive) return;
  try {
    if (!updater) {
      ({ autoUpdater: updater } = require("electron-updater"));
      // The repository is public, so the Releases feed needs no token and
      // updates work on any machine out of the box.
      updater.autoDownload = true;
      updater.autoInstallOnAppQuit = true;
      updater.on("update-available", (i) => announce({ kind: "system", text: `Update ${i.version} downloading…` }));
      updater.on("update-not-available", () => {
        if (interactive) announce({ kind: "system", text: "Already up to date." });
      });
      updater.on("error", (e) => {
        const msg = String(e && e.message ? e.message : e);
        // Before the first tag there is simply nothing to find. Saying
        // "failed" makes a normal state look broken.
        if (/No published versions|404|Cannot find latest/i.test(msg)) {
          announce({ kind: "system", text: "No releases published yet - nothing to update to." });
        } else {
          announce({ kind: "system", text: `Update check failed: ${msg}` });
        }
      });
      updater.on("update-downloaded", async (i) => {
        announce({ kind: "system", text: `Update ${i.version} ready.` });
        const { response } = await dialog.showMessageBox(win ?? undefined, {
          type: "info",
          buttons: ["Restart now", "Later"],
          defaultId: 0,
          title: "Update ready",
          message: `Agent Pi ${i.version} is ready to install.`,
          detail: "It will also install automatically next time you quit.",
        });
        if (response === 0) {
          quitting = true;
          updater.quitAndInstall();
        }
      });
    }
    // checkForUpdates() both emits 'error' and returns a rejecting promise.
    // Handling only the event left an unhandled rejection printing a stack
    // on every check until the first release exists.
    const pending = updater.checkForUpdates();
    if (pending && typeof pending.catch === "function") {
      pending.catch(() => {
        /* already reported by the 'error' handler above */
      });
    }
  } catch (err) {
    if (interactive) announce({ kind: "system", text: `Updater unavailable: ${err.message}` });
  }
}

// ------------------------------------------------------------------ lifecycle

// A long-running background app should survive a stray rejection from a
// dependency rather than printing a bare stack or exiting. Report it where
// it can be read, and carry on.
process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  try {
    announce({ kind: "system", text: `Background error (handled): ${msg}` });
  } catch {
    console.error("unhandledRejection:", msg);
  }
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) {
      win.show();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    // Packaged, the .mjs modules ship as extraResources; in development
    // they sit beside the repo. Same files either way — they are the ones
    // the test suite covers, deliberately not a bundled copy.
    const modDir = app.isPackaged
      ? join(process.resourcesPath, "app", "src", "desktop")
      : join(__dirname, "..", "src", "desktop");
    const url = (f) => pathToFileURL(join(modDir, f)).href;
    mods = {
      protocol: await import(url("protocol.mjs")),
      settings: await import(url("settings.mjs")),
      name: await import(pathToFileURL(join(modDir, "..", "soul", "name.mjs")).href),
      roster: await import(pathToFileURL(join(modDir, "..", "agents", "roster.mjs")).href),
      localenv: await import(url("localenv.mjs")),
    };
    settings = loadSettings();

    if (settings.launchAtLogin && app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: true, args: ["--hidden"] });
    }

    createWindow();
    buildTray();
    startAll();

    if (settings.autoUpdate) {
      setTimeout(() => checkForUpdates(false), 8000);
      setInterval(() => checkForUpdates(false), 6 * 60 * 60 * 1000);
    }
  });

  // Deliberately no window-all-closed quit: the agent runs in the
  // background, and closing the window is not quitting.
  app.on("window-all-closed", () => {
    if (!settings || !settings.closeToTray) {
      quitting = true;
      app.quit();
    }
  });

  app.on("before-quit", () => {
    quitting = true;
    stopAll();
  });
}

// ------------------------------------------------------------------------ ipc

ipcMain.handle("settings:get", () => settings);

ipcMain.handle("settings:set", (_e, next) => {
  const before = settings;
  saveSettings({ ...settings, ...next });
  if (app.isPackaged && before.launchAtLogin !== settings.launchAtLogin) {
    app.setLoginItemSettings({ openAtLogin: settings.launchAtLogin, args: ["--hidden"] });
  }
  if (win && !win.isDestroyed() && process.platform === "win32" && win.setTitleBarOverlay) {
    const t = mods.settings.themeTokens(settings);
    try {
      win.setTitleBarOverlay({ color: t["--bg-elev"], symbolColor: t["--text-dim"], height: 36 });
    } catch {
      /* not supported on this build */
    }
  }
  buildTray();
  return settings;
});

ipcMain.handle("agent:send", (_e, payload) => {
  const soul = (payload && payload.agent) || defaultSoul();
  const sess = sessionFor(soul);
  if (!sess) return { ok: false, reason: `no agent called "${soul}"` };
  if (!sess.child) return { ok: false, reason: `${sess.name || sess.def.label} is not running` };
  const line = typeof payload?.text === "string" ? payload.text : String(payload?.text ?? "");
  if (!line.trim()) return { ok: false, reason: "empty" };
  record(sess, { kind: "user", text: line });
  try {
    sess.child.stdin.write(mods.protocol.promptCommand(line, `req-${Date.now().toString(36)}`));
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
});

ipcMain.handle("ui:answer", (_e, payload) => {
  const soul = (payload && payload.agent) || defaultSoul();
  const ok = answerDialog(
    soul,
    payload && payload.id,
    payload && payload.answer ? payload.answer : { cancelled: true },
  );
  return { ok };
});

ipcMain.handle("agent:restart", (_e, payload) => {
  const soul = (payload && payload.agent) || null;
  if (soul) {
    stopAgent(soul);
    startAgent(soul);
  } else {
    // No agent named: re-read agents.json and bring the whole roster up.
    // This is how a newly added third agent arrives without a rebuild.
    stopAll();
    startAll();
  }
  buildTray();
  return { ok: true };
});

/** Every agent's status at once, which is what the tab strip is built from. */
ipcMain.handle("agents:list", () => {
  const root = settings ? resolveAgentRoot() : null;
  return {
    root,
    ready: root ? agentReady(root) : false,
    version: app.getVersion(),
    packaged: app.isPackaged,
    agents: [...sessions.values()].map((sess) => statusOf(sess, root)),
  };
});

ipcMain.handle("agent:transcript", (_e, payload) => {
  const sess = sessionFor((payload && payload.agent) || defaultSoul());
  return sess ? sess.transcript : [];
});

ipcMain.handle("app:notices", () => appLog);
ipcMain.handle("app:checkUpdates", () => checkForUpdates(true));
ipcMain.handle("app:openAgentFolder", () => shell.openPath(resolveAgentRoot()));
ipcMain.handle("app:openRepo", () => shell.openExternal(`https://github.com/${REPO}`));
