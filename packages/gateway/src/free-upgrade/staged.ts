import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FREE_UPGRADE_CONTROL_PATH } from "@matrix-os/contracts/free-upgrade-transfer";
import { createExecutionAdmissionFence } from "../execution-admission-fence.js";
import { createGuestUpgradeControl, guestIsFenced } from "./routes.js";

/** Keeps host controls available while an upgrade prevents starting the owner runtime. */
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
  if (process.env.MATRIX_FREE_UPGRADE_STAGED !== "true" && !await guestIsFenced()) {
    throw new Error("Gateway has no active upgrade fence");
  }
  serve({ fetch: createStagedUpgradeApp().fetch, hostname: process.env.MATRIX_BIND_HOST, port: Number(process.env.PORT ?? 4000) });
}
