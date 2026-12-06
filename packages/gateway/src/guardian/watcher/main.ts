import { spawn } from "node:child_process";
import { runWatcher } from "./watcher.js";

/** Entry point of `matrix-guardian.service` (see distro/customer-vps/host-bin/matrix-guardian). */

const log = (message: string) => console.log(`[matrix-guardian] ${message}`);

let handle: { stop(): void } | null = null;
const shutdown = () => {
  handle?.stop();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

runWatcher({ env: process.env, spawn, now: Date.now, log, exit: (code) => process.exit(code) })
  .then((running) => { handle = running; })
  .catch((err: unknown) => {
    console.error(`[matrix-guardian] fatal: ${err instanceof Error ? err.name : "UnknownError"}`);
    process.exit(1);
  });
