import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { open, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { RUNTIME_DIR, assertRuntimeOwner } from "./runtime-paths";

const PID_FILE = join(RUNTIME_DIR, "daemon.pid");

export interface VerifiedPidOwner {
  version: 1;
  pid: number;
  fingerprint: string;
}

export interface LegacyPidOwner {
  version: 0;
  pid: number;
  fingerprint: null;
}

export type PidOwner = VerifiedPidOwner | LegacyPidOwner;
export type PidInspection =
  | { status: "missing" }
  | { status: "dead"; owner: PidOwner }
  | { status: "reused"; owner: VerifiedPidOwner }
  | { status: "legacy-live"; owner: LegacyPidOwner }
  | { status: "verified-live"; owner: VerifiedPidOwner };

type SignalProbe = (pid: number) => void;
type FingerprintProbe = (pid: number) => string;

export function getPidPath(): string {
  return PID_FILE;
}

export function parsePid(raw: string): number {
  const value = raw.trim();
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error(`Invalid PID file contents: ${JSON.stringify(value)}`);
  }

  const pid = Number(value);
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error(`Invalid PID file contents: ${JSON.stringify(value)}`);
  }
  return pid;
}

export function parsePidOwner(raw: string): PidOwner {
  const value = raw.trim();
  if (!value.startsWith("{")) {
    return { version: 0, pid: parsePid(value), fingerprint: null };
  }

  let parsed: Partial<VerifiedPidOwner>;
  try {
    parsed = JSON.parse(value) as Partial<VerifiedPidOwner>;
  } catch {
    throw new Error("Invalid daemon PID owner record.");
  }
  if (
    parsed.version !== 1
    || !Number.isSafeInteger(parsed.pid)
    || Number(parsed.pid) <= 0
    || typeof parsed.fingerprint !== "string"
    || !parsed.fingerprint
    || parsed.fingerprint.length > 512
  ) {
    throw new Error("Invalid daemon PID owner record.");
  }
  return parsed as VerifiedPidOwner;
}

/** Return false only when the OS confirms the process does not exist. */
export function probePid(
  pid: number,
  signalProbe: SignalProbe = (candidate) => process.kill(candidate, 0),
): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`Invalid PID: ${pid}`);
  try {
    signalProbe(pid);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/** Stable OS process-creation identity used to detect PID reuse. */
export function getProcessFingerprint(pid: number): string {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`Invalid PID: ${pid}`);

  if (process.platform === "linux") {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const endOfName = stat.lastIndexOf(")");
    if (endOfName < 0) throw new Error(`Cannot read process creation identity for PID ${pid}.`);
    const fields = stat.slice(endOfName + 2).trim().split(/\s+/);
    const startTicks = fields[19];
    if (!startTicks) throw new Error(`Cannot read process creation identity for PID ${pid}.`);
    const bootId = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return `linux:${bootId}:${startTicks}`;
  }

  if (process.platform === "win32") {
    const powershell = join(
      process.env.SystemRoot || "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const output = execFileSync(powershell, [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks.ToString()`,
    ], { encoding: "utf8", windowsHide: true }).trim();
    if (!/^\d+$/.test(output)) throw new Error(`Cannot read process creation identity for PID ${pid}.`);
    return `win32:${output}`;
  }

  if (process.platform === "darwin") {
    const output = execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
    }).trim();
    if (!output) throw new Error(`Cannot read process creation identity for PID ${pid}.`);
    return `darwin:${output}`;
  }

  throw new Error(`Process creation identity is unsupported on ${process.platform}.`);
}

export async function readPidOwnerAt(path: string): Promise<PidOwner | null> {
  try {
    return parsePidOwner(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function inspectPidAt(
  path: string,
  signalProbe?: SignalProbe,
  fingerprintProbe: FingerprintProbe = getProcessFingerprint,
): Promise<PidInspection> {
  const owner = await readPidOwnerAt(path);
  if (!owner) return { status: "missing" };
  if (!probePid(owner.pid, signalProbe)) return { status: "dead", owner };
  if (owner.version === 0) return { status: "legacy-live", owner };

  let fingerprint: string;
  try {
    fingerprint = fingerprintProbe(owner.pid);
  } catch (error) {
    if (!probePid(owner.pid, signalProbe)) return { status: "dead", owner };
    throw error;
  }
  return fingerprint === owner.fingerprint
    ? { status: "verified-live", owner }
    : { status: "reused", owner };
}

/** Read-only liveness helper. Legacy records may be observed but never signalled. */
export async function readLivePidAt(path: string): Promise<number | null> {
  const inspection = await inspectPidAt(path);
  return inspection.status === "verified-live" || inspection.status === "legacy-live"
    ? inspection.owner.pid
    : null;
}

export async function readPidAt(path: string): Promise<number | null> {
  return (await readPidOwnerAt(path))?.pid ?? null;
}

export async function removePidOwnerIfMatches(path: string, expected: PidOwner): Promise<boolean> {
  const current = await readPidOwnerAt(path);
  if (
    !current
    || current.pid !== expected.pid
    || current.version !== expected.version
    || current.fingerprint !== expected.fingerprint
  ) return false;
  try {
    await unlink(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** @deprecated Call removePidOwnerIfMatches with the full ownership record. */
export async function removePidFileIfMatches(path: string, expectedPid: number): Promise<boolean> {
  const current = await readPidOwnerAt(path);
  if (!current || current.pid !== expectedPid || current.version !== 0) return false;
  return removePidOwnerIfMatches(path, current);
}

async function createPidFile(path: string, owner: VerifiedPidOwner): Promise<void> {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(owner) + "\n", "utf8");
  } catch (error) {
    await handle.close();
    try { await unlink(path); } catch {}
    throw error;
  }
  await handle.close();
}

/** Exclusively claim a PID path, retrying after a confirmed-dead or reused owner. */
export async function claimPidFile(
  path: string,
  pid = process.pid,
  signalProbe?: SignalProbe,
  fingerprintProbe: FingerprintProbe = getProcessFingerprint,
): Promise<VerifiedPidOwner> {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`Invalid PID: ${pid}`);
  const owner: VerifiedPidOwner = { version: 1, pid, fingerprint: fingerprintProbe(pid) };

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await createPidFile(path, owner);
      return owner;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }

    const inspection = await inspectPidAt(path, signalProbe, fingerprintProbe);
    if (inspection.status === "missing") continue;
    if (inspection.status === "verified-live") {
      throw new Error(`Daemon PID file is already owned by running process ${inspection.owner.pid}.`);
    }
    if (inspection.status === "legacy-live") {
      throw new Error(
        `Refusing to replace unverifiable legacy PID file for live process ${inspection.owner.pid}; stop it manually and remove the PID file.`,
      );
    }
    await removePidOwnerIfMatches(path, inspection.owner);
  }

  throw new Error(`Could not exclusively claim daemon PID file: ${path}`);
}

export function isPidOwnerLive(
  owner: VerifiedPidOwner,
  signalProbe?: SignalProbe,
  fingerprintProbe: FingerprintProbe = getProcessFingerprint,
): boolean {
  if (!probePid(owner.pid, signalProbe)) return false;
  try {
    return fingerprintProbe(owner.pid) === owner.fingerprint;
  } catch (error) {
    if (!probePid(owner.pid, signalProbe)) return false;
    throw error;
  }
}

/** Signal only after verifying that PID still has the recorded creation identity. */
export function signalPidOwner(
  owner: VerifiedPidOwner,
  signal: NodeJS.Signals,
  signalProbe?: SignalProbe,
  fingerprintProbe: FingerprintProbe = getProcessFingerprint,
): boolean {
  if (!isPidOwnerLive(owner, signalProbe, fingerprintProbe)) return false;
  try {
    process.kill(owner.pid, signal);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/** Check this project's PID file, cleaning only a confirmed-stale exact record. */
export async function checkExistingDaemon(): Promise<number | null> {
  if (!existsSync(RUNTIME_DIR)) return null;
  await assertRuntimeOwner();
  const inspection = await inspectPidAt(PID_FILE);
  if (inspection.status === "missing") return null;
  if (inspection.status === "verified-live") return inspection.owner.pid;
  if (inspection.status === "legacy-live") {
    throw new Error(
      `Unverifiable legacy PID file references live process ${inspection.owner.pid}; refusing automatic daemon control.`,
    );
  }
  await removePidOwnerIfMatches(PID_FILE, inspection.owner);
  return null;
}

export async function writePidFile(): Promise<void> {
  await assertRuntimeOwner();
  await claimPidFile(PID_FILE);
}

export async function cleanupPidFile(expectedPid = process.pid): Promise<void> {
  if (!existsSync(RUNTIME_DIR)) return;
  await assertRuntimeOwner();
  const owner = await readPidOwnerAt(PID_FILE);
  if (!owner || owner.version !== 1 || owner.pid !== expectedPid) return;
  if (!isPidOwnerLive(owner)) return;
  await removePidOwnerIfMatches(PID_FILE, owner);
}
