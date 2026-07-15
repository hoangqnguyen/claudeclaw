import { unlink, readdir } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { getPidPath, inspectPidAt, removePidOwnerIfMatches, signalPidOwner } from "../pid";
import { RUNTIME_DIR, assertDefaultRuntimeOwner, assertRuntimeOwner, getLocalProjectsRoot } from "../runtime-paths";

const HEARTBEAT_DIR = RUNTIME_DIR;

export async function stop() {
  if (!existsSync(RUNTIME_DIR)) {
    console.log("No daemon is running (runtime state not found).");
    process.exit(0);
  }
  await assertRuntimeOwner();
  const pidFile = getPidPath();
  const inspection = await inspectPidAt(pidFile);
  if (inspection.status === "missing") {
    console.log("No daemon is running (PID file not found).");
    process.exit(0);
  }

  const pid = inspection.owner.pid;
  if (inspection.status === "legacy-live") {
    console.error(`Refusing to signal PID ${pid}: this legacy PID file has no process-creation fingerprint.`);
    console.error("Stop that daemon manually, then remove its daemon.pid file.");
    process.exit(1);
  }
  if (inspection.status === "dead" || inspection.status === "reused") {
    console.log(`Daemon owner ${pid} is no longer running.`);
    await removePidOwnerIfMatches(pidFile, inspection.owner);
  } else if (signalPidOwner(inspection.owner, "SIGTERM")) {
    console.log(`Stop requested for daemon (PID ${pid}).`);
  } else {
    console.log(`Daemon owner ${pid} is no longer running.`);
    await removePidOwnerIfMatches(pidFile, inspection.owner);
  }

  try {
    await unlink(join(HEARTBEAT_DIR, "state.json"));
  } catch {
    // already gone
  }

  process.exit(0);
}

export async function stopAll() {
  const projectsDir = getLocalProjectsRoot();
  let dirs: Array<{ name: string; isDirectory(): boolean }>;
  try {
    dirs = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    console.log("No projects found.");
    process.exit(0);
  }

  let found = 0;
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const runtimeDir = join(projectsDir, dir.name);
    const pidFile = join(runtimeDir, "daemon.pid");
    let projectPath: string;

    try {
      const owner = await assertDefaultRuntimeOwner(runtimeDir);
      projectPath = owner.projectRoot;
    } catch {
      continue;
    }

    let inspection: Awaited<ReturnType<typeof inspectPidAt>>;
    try {
      inspection = await inspectPidAt(pidFile);
    } catch {
      console.log(`Refused unreadable daemon state - ${projectPath}`);
      continue;
    }
    if (inspection.status === "missing") continue;
    const pid = inspection.owner.pid;
    if (inspection.status === "dead" || inspection.status === "reused") {
      await removePidOwnerIfMatches(pidFile, inspection.owner);
      continue;
    }

    if (inspection.status === "legacy-live") {
      console.log(`Refused unverifiable legacy PID ${pid} - ${projectPath}`);
      continue;
    }

    found++;
    try {
      if (!signalPidOwner(inspection.owner, "SIGTERM")) {
        await removePidOwnerIfMatches(pidFile, inspection.owner);
        console.log(`Stale PID ${pid} - ${projectPath}`);
        continue;
      }
      console.log(`\x1b[33m■ Stopped\x1b[0m PID ${pid} — ${projectPath}`);
    } catch {
      console.log(`\x1b[31m✗ Failed to stop\x1b[0m PID ${pid} — ${projectPath}`);
    }
  }

  if (found === 0) {
    console.log("No running daemons found.");
  }

  process.exit(0);
}
