import { initConfig } from "../config";
import { LOGS_DIR, RUNTIME_DIR } from "../runtime-paths";

/** Claim and initialize this project's machine-local runtime before detached startup. */
export async function prepare(): Promise<void> {
  await initConfig();
  console.log(`Runtime state: ${RUNTIME_DIR}`);
  console.log(`Logs: ${LOGS_DIR}`);
}
