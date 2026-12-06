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

## Running in the background

Closing the window hides it; the agent keeps running. The tray icon gives
show/hide, the autonomy level, restart, update check, and quit. "Launch at
login" starts it hidden.

To actually quit, use Quit in the tray menu. Turn off "Keep running when
the window closes" if you would rather the window close mean exit.

## If it never answers

The app launches Pi with `pi --rpc`. If that flag differs on your build,
Settings → Agent → Arguments changes it with no rebuild, and raw stdout
appears in the transcript so you can see what Pi actually said. Any
unrecognised event shape is rendered with an expandable "unrecognised
event" block rather than being dropped, which is also how you find out
what this Pi build emits.
