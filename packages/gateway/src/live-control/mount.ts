import type { Context, Hono } from "hono";
import type { createNodeWebSocket } from "@hono/node-ws";
import { listApps } from "../apps.js";
import { hasGeminiLiveConnection, type GeminiLiveConnection } from "../onboarding/gemini-live.js";
import type { RequestPrincipal } from "../request-principal.js";
import { registerLiveControlRoutes } from "../server/live-control-routes.js";
import type { SharedBrowserBroker } from "../shared-browser/broker.js";
import { createGeminiLiveModel } from "./gemini-live-model.js";
import { resolveLiveControlModelConnection } from "./model-connection.js";
import { createLiveControlRuntime, type LiveControlRuntime } from "./runtime.js";
import { createLiveControlSettingsStore } from "./settings-store.js";

/**
 * Builds Live Control (spec 2798) and mounts its routes. It is off unless
 * MATRIX_LIVE_CONTROL_ENABLED is "true" (the installed-capability gate), and
 * reports itself unavailable without the shared browser or a Gemini Live
 * connection: the gateway's own, or the computer's LIVE_CONTROL_GEMINI_API_KEY
 * when one is set. The caller closes the returned runtime before the shared browser.
 */
export function mountLiveControl(options: {
  app: Hono;
  upgradeWebSocket: ReturnType<typeof createNodeWebSocket>["upgradeWebSocket"];
  env: NodeJS.ProcessEnv;
  homePath: string;
  ownerId: string | undefined;
  broker: SharedBrowserBroker | undefined;
  geminiLiveConnection: GeminiLiveConnection;
  getPrincipal(c: Context): RequestPrincipal;
}): LiveControlRuntime {
  const settings = createLiveControlSettingsStore({ homePath: options.homePath });
  const connection = resolveLiveControlModelConnection(options.env, options.geminiLiveConnection);
  const runtime = createLiveControlRuntime({
    settings,
    enabled: options.env.MATRIX_LIVE_CONTROL_ENABLED === "true",
    ownerId: options.ownerId,
    broker: options.broker,
    connectModel: hasGeminiLiveConnection(connection)
      ? createGeminiLiveModel({ connection, model: options.env.LIVE_CONTROL_GEMINI_MODEL ?? "gemini-4-live" })
      : undefined,
    listApps: async () => (await listApps(options.homePath)).map((entry) => entry.name),
  });
  registerLiveControlRoutes({ app: options.app, upgradeWebSocket: options.upgradeWebSocket, runtime, settings, getPrincipal: options.getPrincipal });
  return runtime;
}
