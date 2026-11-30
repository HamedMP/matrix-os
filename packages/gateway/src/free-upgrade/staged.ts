import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FREE_UPGRADE_CONTROL_PATH } from "@matrix-os/contracts/free-upgrade-transfer";
import { createExecutionAdmissionFence } from "../execution-admission-fence.js";
import { createGuestUpgradeControl } from "./routes.js";

/** Serves verification and activation while the restored owner home stays untouched. */
export function createStagedUpgradeApp() {
  const app = new Hono();
  const control = createGuestUpgradeControl({
    fence: createExecutionAdmissionFence(),
    idle: () => true,
    onFence: () => undefined,
    onResume: () => undefined,
    cancelRuns: () => undefined,
  });
  app.get("/health", (c) => c.json({ status: "ok" }));
  app.route(FREE_UPGRADE_CONTROL_PATH, control.app);
  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.MATRIX_FREE_UPGRADE_STAGED !== "true") throw new Error("Gateway is not a staged upgrade");
  serve({ fetch: createStagedUpgradeApp().fetch, hostname: process.env.MATRIX_BIND_HOST, port: Number(process.env.PORT ?? 4000) });
}
