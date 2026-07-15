import { homedir } from "node:os";
import { join } from "node:path";
import {
  acquireReceiveLease,
  receiveLeasePath,
  type ReceiveLeaseOwner,
  type ReceiveLeaseResult,
} from "./receive-lease";

export type TelegramLeaseOwner = ReceiveLeaseOwner;
export type TelegramLeaseResult = ReceiveLeaseResult;

function defaultLockDir(): string {
  return join(homedir(), ".claudeclaw", "locks", "telegram");
}

export function telegramLeasePath(token: string, lockDir = defaultLockDir()): string {
  return receiveLeasePath("telegram", token, lockDir);
}

/** Sending does not require this lease; only getUpdates long polling does. */
export function acquireTelegramPollingLease(
  token: string,
  lockDir = defaultLockDir(),
): Promise<TelegramLeaseResult> {
  return acquireReceiveLease("telegram", token, lockDir);
}
