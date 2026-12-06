/**
 * Stop a running Agent Pi before rebuilding.
 *
 * The app closes to tray by design: shutting the window leaves the agent
 * working. The cost is that Windows then holds a lock on the executable,
 * and electron-builder fails with
 *
 *   remove ...\win-unpacked\Agent Pi.exe: Access is denied
 *
 * which names a permission problem rather than the actual cause. Running
 * this as a predist step turns a confusing build failure into nothing at
 * all.
 *
 * Deliberately narrow and deliberately quiet: it targets this app's exact
 * executable name, never a pattern, and it exits 0 when nothing is
 * running, when the platform has no such command, or when the kill fails.
 * A build script must not take the build down because a cleanup step
 * found nothing to clean.
 */
const { execFileSync } = require("node:child_process");

const EXE = "Agent Pi.exe";
const MAC_APP = "Agent Pi";

function run(cmd, args) {
  try {
    execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

if (process.platform === "win32") {
  // /IM matches the image name exactly; nothing else is touched.
  const stopped = run("taskkill", ["/IM", EXE, "/F"]);
  console.log(stopped ? `Stopped a running ${EXE}.` : `No running ${EXE} to stop.`);
} else if (process.platform === "darwin") {
  const stopped = run("pkill", ["-x", MAC_APP]);
  console.log(stopped ? `Stopped a running ${MAC_APP}.` : `No running ${MAC_APP} to stop.`);
} else {
  console.log("Nothing to stop on this platform.");
}

// Always succeed: this is housekeeping, not a gate.
process.exit(0);
