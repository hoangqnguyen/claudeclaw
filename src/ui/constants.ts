import { join } from "path";
import { LOGS_DIR, RUNTIME_DIR, SETTINGS_FILE } from "../runtime-paths";

export const HEARTBEAT_DIR = RUNTIME_DIR;
export { LOGS_DIR, SETTINGS_FILE };
export const SESSION_FILE = join(RUNTIME_DIR, "session.json");
export const STATE_FILE = join(RUNTIME_DIR, "state.json");
