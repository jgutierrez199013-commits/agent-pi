# The desktop app

The exe is a shell and an updater. **It is not the agent.**

That separation is load bearing. The agent commits its own soul files and
rewrites its own source, which cannot happen inside an installed app
directory under Program Files. So:

| | where it lives | how it updates |
| --- | --- | --- |
| the app | `%LOCALAPPDATA%\Programs\Agent Pi` | electron-updater, from GitHub Releases |
| the agent | `%USERPROFILE%\agent-pi` (writable) | its own commits, and `git pull` |
| its memory and journal | `%APPDATA%\Agent Pi\agent` | never touched by an app update |

On first run, if the agent checkout is missing, the app clones it. A real
clone rather than a copy out of the bundle, because that is what gives the
agent a remote to pull from and a history for its soul diffs to land in.

## Building the installer

Requires Node 22.19+ and network access for `npm install`.

```powershell
cd desktop
npm install
npm run dist          # -> dist\AgentPi-Setup-0.3.0.exe
```

`npm run dist` builds without publishing. `npm run release` builds and
uploads to GitHub Releases, which is what the updater reads.

Or let CI do it: push a tag and `.github/workflows/release.yml` runs the
agent's test suite first, refuses to build on a red tree, then publishes
the installer and `latest.yml`.

```powershell
cd desktop
npm version --no-git-tag-version 0.3.1
cd ..
git commit -am "release v0.3.1"
git tag v0.3.1
git push --follow-tags
```

## Auto-update

The repository is public, so the Releases feed needs no token and updates
work on any machine with no setup.

The app checks on launch and every six hours, downloads in the background,
and offers a restart when a build is ready. It also installs on quit, so
declining the prompt is not declining the update.

What is public is the machinery, the charter and Shelly's soul skeleton.
No credentials: `keys.json`, `rooms.json` and `.env` are gitignored, the
floor refuses to write them in the first place, and anything identifying
lives in gitignored `*.local.md` files that are read at runtime and never
committed.

## Building and running the desktop app

```powershell
cd desktop
npm.cmd run setup     # install, then fetch the Electron runtime
npm.cmd start         # run from source
npm.cmd run dist      # build the installer
```

`npm.cmd`, not `npm`: on a stock Windows box the execution policy blocks
`npm.ps1`.

### Why `run setup` and not just `npm install`

Newer npm gates package install scripts by default:

```
npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
npm warn install-scripts   electron@34.5.8 (postinstall: node install.js)
```

That postinstall is the step that downloads the Electron runtime. Skipped,
`node_modules/electron` exists with no binary in it and `electron .` fails
with "Electron failed to install correctly, please delete
node_modules/electron". `npm run setup` installs with scripts off and then
runs that one script explicitly, which needs no npm configuration change.
`npm install-scripts approve electron` is npm's own route to the same end.

`npm run dist` is unaffected: electron-builder downloads its own copy of
Electron rather than using the one in node_modules.

### "Access is denied" when rebuilding

```
remove ...\dist\win-unpacked\Agent Pi.exe: Access is denied
```

The app is still running. Closing the window hides it to tray by design -
the agent keeps working - so Windows holds a lock on the executable and
electron-builder cannot replace it. The message names a permission problem
rather than the real cause, which makes it easy to misread.

`npm run dist`, `start` and `release` each run `scripts/stop-running.cjs`
first, which stops the app by its exact executable name and succeeds
whether or not anything was running. To quit by hand: right-click the tray
icon and choose Quit, or

```powershell
Stop-Process -Name "Agent Pi" -Force -ErrorAction SilentlyContinue
```

Closing the window is not quitting. That is the point of the app, and it
is the one place the design bites.

### Which checkout the app drives

In order: the Agent folder setting, then `AGENT_PI_SELF_ROOT`, then the
repo beside `desktop/` when running from source, then
`%USERPROFILE%\agent-pi`, cloned on first run if missing.

Running from source therefore uses the checkout you are working in, which
is usually what you want while iterating - including whatever
`*.local.md` files live there. The packaged app falls through to the home
directory unless told otherwise, so set the Agent folder once after
installing.

## When the Windows build fails on a symlink

```
ERROR: Cannot create symbolic link : A required privilege is not held
by the client. : ...winCodeSign\...\darwin\10.12\lib\libcrypto.dylib
```

electron-builder downloads `winCodeSign` to sign and stamp the
executable. That bundle keeps its macOS libraries as symlinks, and
creating a symlink on Windows requires `SeCreateSymbolicLinkPrivilege`,
which a standard user account does not hold. So the build dies extracting
mac files it has no use for on Windows.

This config sets `signAndEditExecutable: false`, so the step is skipped
and the download never happens. Nothing is lost without a signing
certificate: the exe is unsigned either way, and the only casualty is
custom icon/version metadata stamped into the binary.

Note that packaging finishes *before* this step. If you hit it on an older
checkout, `dist\win-unpacked\Agent Pi.exe` is already built and runs
without installing.

To sign for real later, set `signAndEditExecutable` back to true and grant
the privilege one of two ways:

- **Windows Developer Mode** - Settings, System, For developers, Developer
  Mode on. Per-user, no admin, survives reboots. The better option.
- **An elevated shell** - run the build from an Administrator terminal.

The `dir` target is kept alongside `nsis` on purpose: it produces
`win-unpacked`, which launches without installing and is the quickest way
to check a GUI change.

## The GUI

Purple, red and black, generated from two hue sliders rather than fixed
hex, so the whole palette moves together. The tokens come from
`src/desktop/settings.mjs`, which the test suite checks for WCAG AA
contrast at every hue and intensity — the sliders cannot be dragged into
an unreadable window.

Adjustable: both hues, intensity, density (compact / comfortable / roomy),
text size. All live, no restart.

## Tabs, one per agent

The app spawns one `pi --mode rpc` child per entry in `agents.json` and
gives each one a tab. They run at the same time: switching tabs does not
pause, interrupt or restart the other agent. Each keeps its own

- child process and stdin, so a prompt goes only to the agent you are
  looking at
- transcript and scroll position
- in-flight streaming bubble, thinking block, tool rows and bash output
- accent, a fixed `hueShift` off the configured accent hue, so the two are
  told apart without either leaving the palette

A tab shows a count of what arrived while you were on the other one. It
shows `!` instead when that agent is **blocked on a dialog** — Pi dialogs
stop the agent until they are answered, so an unanswered one on a tab
nobody is looking at would otherwise sit there silently. The badge
pulses until you answer it.

`Ctrl+Tab` cycles agents. The titlebar name, status dot and restart button
all follow the active tab; the tray has a start/restart entry per agent.

Transcripts are loaded the first time a tab is opened rather than at
launch: the other agent may have been working for an hour before anyone
looks at it.

"Reload roster" in Settings re-reads `agents.json` and brings the whole
set up again, so adding a third agent needs no rebuild. An agent dropped
from the file is only stopped once it is idle — killing a running agent
because a file changed would lose its turn.

App-level notices (updates, updater failures) go to a separate channel and
render centred and dashed, never inside an agent's transcript. "Update
ready" in the middle of Shelly's turn reads as something she said.

## Running in the background

Closing the window hides it; the agents keep running. The tray icon gives
show/hide, the autonomy level, a start/restart entry per agent, update
check, and quit. "Launch at login" starts it hidden.

To actually quit, use Quit in the tray menu. Turn off "Keep running when
the window closes" if you would rather the window close mean exit.

## If it never answers

The app launches Pi with `pi --rpc`. If that flag differs on your build,
Settings → Agent → Arguments changes it with no rebuild, and raw stdout
appears in the transcript so you can see what Pi actually said. Any
unrecognised event shape is rendered with an expandable "unrecognised
event" block rather than being dropped, which is also how you find out
what this Pi build emits.
