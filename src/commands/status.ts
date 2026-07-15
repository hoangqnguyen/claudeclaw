import { join } from "path";
import { readdir } from "fs/promises";
import { existsSync } from "fs";
import { getJobsDir, getAgentsDir, loadSettings } from "../config";
import { RUNTIME_DIR, SETTINGS_FILE, assertDefaultRuntimeOwner, assertRuntimeOwner, getLocalProjectsRoot } from "../runtime-paths";
import { readLivePidAt } from "../pid";

const HEARTBEAT_DIR = RUNTIME_DIR;
const PID_FILE = join(HEARTBEAT_DIR, "daemon.pid");
const STATE_FILE = join(HEARTBEAT_DIR, "state.json");

function formatCountdown(ms: number): string {
  if (ms <= 0) return "now!";
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return "<1m";
}

async function findAllDaemons(): Promise<{ path: string; pid: number }[]> {
  const projectsDir = getLocalProjectsRoot();
  const results: { path: string; pid: number }[] = [];

  let dirs: Array<{ name: string; isDirectory(): boolean }>;
  try {
    dirs = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const runtimeDir = join(projectsDir, dir.name);
    const pidFile = join(runtimeDir, "daemon.pid");

    let owner;
    try {
      owner = await assertDefaultRuntimeOwner(runtimeDir);
    } catch {
      continue;
    }

    try {
      const pid = await readLivePidAt(pidFile);
      if (pid !== null) results.push({ path: owner.projectRoot, pid });
    } catch {
      console.warn(`Skipped unreadable daemon state: ${runtimeDir}`);
    }
  }

  return results;
}

async function showAll(): Promise<void> {
  const daemons = await findAllDaemons();

  if (daemons.length === 0) {
    console.log(`\x1b[31m○ No running daemons found\x1b[0m`);
    return;
  }

  console.log(`Found ${daemons.length} running daemon(s):\n`);
  for (const d of daemons) {
    console.log(`\x1b[32m● Running\x1b[0m PID ${d.pid} — ${d.path}`);
  }
}

async function showStatus(): Promise<boolean> {
  if (!existsSync(RUNTIME_DIR)) {
    console.log(`\x1b[31m○ Daemon is not running\x1b[0m`);
    return false;
  }
  await assertRuntimeOwner();
  const pid = await readLivePidAt(PID_FILE);

  if (pid === null) {
    console.log(`\x1b[31m○ Daemon is not running\x1b[0m`);
    return false;
  }

  console.log(`\x1b[32m● Daemon is running\x1b[0m (PID ${pid})`);

  try {
    const settings = await Bun.file(SETTINGS_FILE).json();
    const hb = settings.heartbeat;
    const timezone =
      typeof settings?.timezone === "string" && settings.timezone.trim()
        ? settings.timezone.trim()
        : Intl.DateTimeFormat().resolvedOptions().timeZone || "system";
    const windows = Array.isArray(hb?.excludeWindows) ? hb.excludeWindows : [];
    console.log(
      `  Heartbeat: ${hb.enabled ? `every ${hb.interval}m` : "disabled"}`
    );
    if (hb.enabled) {
      console.log(`  Heartbeat timezone: ${timezone}`);
      console.log(`  Quiet windows: ${windows.length > 0 ? windows.length : "none"}`);
    }
  } catch {}

  try {
    const jobLines: string[] = [];
    // Standalone jobs
    try {
      const files = await readdir(getJobsDir());
      for (const f of files.filter((f) => f.endsWith(".md"))) {
        const content = await Bun.file(join(getJobsDir(), f)).text();
        const match = content.match(/schedule:\s*["']?([^"'\n]+)/);
        const schedule = match ? match[1].trim() : "unknown";
        jobLines.push(`    - ${f.replace(/\.md$/, "")} [${schedule}]`);
      }
    } catch {}
    // Agent-scoped jobs: agents/<name>/jobs/*.md
    try {
      const agentDirs = await readdir(getAgentsDir());
      for (const agentName of agentDirs) {
        try {
          const agentJobsDir = join(getAgentsDir(), agentName, "jobs");
          const files = await readdir(agentJobsDir);
          for (const f of files.filter((f) => f.endsWith(".md"))) {
            const content = await Bun.file(join(agentJobsDir, f)).text();
            const match = content.match(/schedule:\s*["']?([^"'\n]+)/);
            const schedule = match ? match[1].trim() : "unknown";
            jobLines.push(`    - ${agentName}/${f.replace(/\.md$/, "")} [${schedule}]`);
          }
        } catch {}
      }
    } catch {}
    if (jobLines.length > 0) {
      console.log(`  Jobs: ${jobLines.length}`);
      for (const line of jobLines) console.log(line);
    }
  } catch {}

  try {
    const state = await Bun.file(STATE_FILE).json();
    const now = Date.now();
    console.log("");
    if (state.heartbeat) {
      console.log(
        `  \x1b[31m♥\x1b[0m Next heartbeat: ${formatCountdown(state.heartbeat.nextAt - now)}`
      );
    }
    for (const job of state.jobs || []) {
      console.log(
        `  → ${job.name}: ${formatCountdown(job.nextAt - now)}`
      );
    }
  } catch {}

  return true;
}

export async function status(args: string[]) {
  // Populate the settings cache so runtime-resolved helpers (e.g. getJobsDir())
  // return configured values rather than compile-time defaults.
  try { await loadSettings(); } catch {}

  if (args.includes("--all")) {
    await showAll();
  } else {
    await showStatus();
  }
}
