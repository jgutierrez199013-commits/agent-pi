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
let pi = null;
let reader = null;
let mods = null;
let settings = null;
let quitting = false;
/** Rolling transcript so a reopened window is not blank. */
const transcript = [];
const MAX_TRANSCRIPT = 600;
/** Text accumulated from the current run's deltas, or null between runs. */
let streaming = null;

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
function chosenName(root) {
  const soul = settings && settings.activeSoul ? settings.activeSoul : "pi";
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

function record(entry, { silent = false } = {}) {
  transcript.push(entry);
  if (transcript.length > MAX_TRANSCRIPT) transcript.splice(0, transcript.length - MAX_TRANSCRIPT);
  // A streamed message is already on screen; replaying it would double it.
  if (!silent) send("agent:event", entry);
}

function startAgent() {
  if (pi) return;
  const root = resolveAgentRoot();

  if (!agentReady(root)) {
    // Clone it rather than making the user do it. A real clone (not a copy
    // out of the bundle) is what gives the agent a remote to pull from and
    // a history for its soul diffs to land in.
    record({ kind: "system", text: `No agent checkout at ${root} — cloning ${REPO}…` });
    const cloned = spawn("git", ["clone", `https://github.com/${REPO}`, root], {
      windowsHide: true,
      shell: process.platform === "win32",
    });
    let err = "";
    cloned.stderr?.setEncoding("utf8");
    cloned.stderr?.on("data", (d) => (err += d));
    cloned.on("exit", (code) => {
      if (code === 0 && agentReady(root)) {
        record({ kind: "system", text: "Cloned. Starting the agent." });
        startAgent();
      } else {
        record({
          kind: "error",
          text:
            `Could not clone the agent (git exit ${code}).\n${err.trim().slice(0, 600)}\n\n` +
            `The repository is private, so git needs your GitHub credentials. ` +
            `Either run this once in a terminal:\n  git clone https://github.com/${REPO} "${root}"\n` +
            `or point Settings -> Agent folder at a copy you already have.`,
        });
      }
    });
    cloned.on("error", (e) =>
      record({ kind: "error", text: `git not found on PATH (${e.message}). Install Git, or clone the agent manually.` }),
    );
    return;
  }

  reader = new mods.protocol.NdjsonReader();
  const env = {
    ...process.env,
    AGENT_PI_SELF_ROOT: root,
    AGENT_PI_SELF_COMMIT: settings.autonomy,
    // The agent's memory and journal belong with the user's data, not in
    // the app bundle, so an app update never disturbs them.
    AGENT_PI_HOME: join(app.getPath("userData"), "agent"),
  };

  try {
    pi = spawn(settings.piCommand, settings.piArgs, {
      cwd: root,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: process.platform === "win32",
    });
  } catch (err) {
    record({ kind: "error", text: `Could not start "${settings.piCommand}": ${err.message}` });
    pi = null;
    return;
  }

  send("agent:status", { running: true, root, name: chosenName(root) });

  pi.stdout.setEncoding("utf8");
  pi.stdout.on("data", (chunk) => {
    for (const ev of reader.push(chunk)) handleEvent(ev);
  });

  pi.stderr.setEncoding("utf8");
  pi.stderr.on("data", (chunk) => {
    const t = chunk.trim();
    if (t) record({ kind: "stderr", text: t });
  });

  pi.on("error", (err) => {
    record({ kind: "error", text: `${settings.piCommand}: ${err.message}` });
  });

  pi.on("exit", (code, signal) => {
    if (reader) for (const ev of reader.flush()) handleEvent(ev);
    if (streaming !== null) {
      record({ kind: "agent", text: streaming }, { silent: true });
      streaming = null;
      send("agent:stream", { end: true, event: "exit" });
    }
    pi = null;
    reader = null;
    send("agent:status", { running: false });
    send("agent:dialog", { clear: true });
    if (!quitting) {
      record({ kind: "system", text: `Agent exited (${signal ?? `code ${code}`}). Press Restart to bring it back.` });
    }
  });
}

function handleEvent(ev) {
  if (ev.type === "overflow") {
    record({ kind: "system", text: `Dropped an oversized message (${ev.dropped} bytes).` });
    return;
  }
  if (ev.type === "raw") {
    record({ kind: "raw", text: ev.line });
    return;
  }

  const c = mods.protocol.classifyEvent(ev.value);

  switch (c.kind) {
    case "silent":
      return;

    // Assistant prose, streamed as fragments into one growing bubble.
    case "delta":
      if (streaming === null) {
        streaming = "";
        send("agent:stream", { start: true });
      }
      streaming += c.text;
      send("agent:stream", { delta: c.text });
      return;

    // text_end is authoritative: it replaces whatever the deltas built.
    case "text_final":
      streaming = c.text;
      send("agent:stream", { replace: c.text });
      return;

    // Reasoning is shown, but kept visually distinct from speech.
    case "thinking":
      send("agent:thinking", { delta: c.text });
      return;
    case "thinking_end":
      send("agent:thinking", { end: true });
      return;

    case "tool_start":
      send("agent:tool", { phase: "start", id: c.id, tool: c.tool, detail: c.detail });
      return;
    case "tool_output":
      send("agent:tool", { phase: "output", id: c.id, tool: c.tool, text: c.text });
      return;
    case "tool_end":
      send("agent:tool", { phase: "end", id: c.id, tool: c.tool, ok: c.ok, text: c.text, ms: c.ms });
      if (!c.ok) {
        note(undefined, "refused", `tool ${c.tool} failed`, { text: String(c.text).slice(0, 300) });
      }
      return;

    case "bash":
      send("agent:bash", { delta: c.text });
      return;

    case "notice":
      record({ kind: "system", text: c.text });
      return;

    // Fire-and-forget extension UI: notify, setStatus, setWidget, setTitle.
    case "ui_notice":
      if (c.method === "setStatus") {
        if (win && !win.isDestroyed()) win.webContents.send("agent:status", { statusText: c.text });
      } else if (c.method === "setWidget") {
        if (c.widgetLines && c.widgetLines.length) {
          record({ kind: "system", text: c.widgetLines.join("\n") });
        }
      } else if (c.text) {
        record({ kind: c.level === "error" ? "error" : "system", text: c.text });
      }
      return;

    // Dialogs BLOCK the agent until answered. If there is no window to
    // ask, cancel immediately rather than leaving it waiting forever.
    case "ui_dialog":
      if (!win || win.isDestroyed()) {
        answerDialog(c.id, { cancelled: true });
        record({ kind: "system", text: `Auto-cancelled a ${c.method} dialog: no window open.` });
        return;
      }
      record({ kind: "system", text: `Waiting on you: ${c.title || c.method}` }, { silent: true });
      send("agent:dialog", c);
      return;

    case "error":
      record({ kind: "error", text: c.text });
      return;

    case "terminal":
      if (streaming !== null) {
        record({ kind: "agent", text: streaming }, { silent: true });
        streaming = null;
      }
      send("agent:stream", { end: true, event: c.event });
      return;

    case "response":
      if (!c.ok) record({ kind: "error", text: `${c.command || "command"} failed: ${c.detail}` });
      return;

    case "text":
      record({ kind: "agent", text: c.text });
      return;

    default:
      // Named, not just "unrecognised": the type is what makes the gap
      // findable, and it is how the remaining vocabulary gets closed.
      record({ kind: "raw", text: `[${c.type}]`, event: ev.value });
      return;
  }
}

/** Reply to an extension_ui_request. Exactly one reply per dialog. */
function answerDialog(id, answer) {
  if (!pi || !id) return false;
  try {
    pi.stdin.write(mods.protocol.uiResponse(id, answer));
    return true;
  } catch (err) {
    log(`failed to answer dialog ${id}: ${err.message}`);
    return false;
  }
}

function log(msg) {
  try {
    record({ kind: "system", text: msg });
  } catch {
    console.error(msg);
  }
}

function stopAgent() {
  if (!pi) return;
  try {
    pi.stdin.end();
    pi.kill();
  } catch {
    /* already gone */
  }
  pi = null;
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
  tray.setToolTip("Agent Pi");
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
          record({ kind: "system", text: `Autonomy set to "${level}". Restart the agent to apply.` });
        },
      })),
    },
    { type: "separator" },
    { label: pi ? "Restart agent" : "Start agent", click: () => { stopAgent(); startAgent(); } },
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
    if (interactive) record({ kind: "system", text: "Updates only apply to the installed build." });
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
      updater.on("update-available", (i) => record({ kind: "system", text: `Update ${i.version} downloading…` }));
      updater.on("update-not-available", () => {
        if (interactive) record({ kind: "system", text: "Already up to date." });
      });
      updater.on("error", (e) => {
        const msg = String(e && e.message ? e.message : e);
        // Before the first tag there is simply nothing to find. Saying
        // "failed" makes a normal state look broken.
        if (/No published versions|404|Cannot find latest/i.test(msg)) {
          record({ kind: "system", text: "No releases published yet - nothing to update to." });
        } else {
          record({ kind: "system", text: `Update check failed: ${msg}` });
        }
      });
      updater.on("update-downloaded", async (i) => {
        record({ kind: "system", text: `Update ${i.version} ready.` });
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
    if (interactive) record({ kind: "system", text: `Updater unavailable: ${err.message}` });
  }
}

// ------------------------------------------------------------------ lifecycle

// A long-running background app should survive a stray rejection from a
// dependency rather than printing a bare stack or exiting. Report it where
// it can be read, and carry on.
process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  try {
    record({ kind: "system", text: `Background error (handled): ${msg}` });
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
    };
    settings = loadSettings();

    if (settings.launchAtLogin && app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: true, args: ["--hidden"] });
    }

    createWindow();
    buildTray();
    startAgent();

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
    stopAgent();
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

ipcMain.handle("agent:send", (_e, text) => {
  if (!pi) return { ok: false, reason: "the agent is not running" };
  const line = typeof text === "string" ? text : String(text ?? "");
  if (!line.trim()) return { ok: false, reason: "empty" };
  record({ kind: "user", text: line });
  try {
    pi.stdin.write(mods.protocol.promptCommand(line, `req-${Date.now().toString(36)}`));
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
});

ipcMain.handle("ui:answer", (_e, payload) => {
  const ok = answerDialog(payload && payload.id, payload && payload.answer ? payload.answer : { cancelled: true });
  return { ok };
});

ipcMain.handle("agent:restart", () => {
  stopAgent();
  startAgent();
  buildTray();
  return { ok: true };
});

ipcMain.handle("agent:status", () => {
  const root = settings ? resolveAgentRoot() : null;
  return {
    running: Boolean(pi),
    root,
    ready: root ? agentReady(root) : false,
    name: root ? chosenName(root) : null,
    version: app.getVersion(),
    packaged: app.isPackaged,
  };
});

ipcMain.handle("agent:transcript", () => transcript);
ipcMain.handle("app:checkUpdates", () => checkForUpdates(true));
ipcMain.handle("app:openAgentFolder", () => shell.openPath(resolveAgentRoot()));
ipcMain.handle("app:openRepo", () => shell.openExternal(`https://github.com/${REPO}`));
