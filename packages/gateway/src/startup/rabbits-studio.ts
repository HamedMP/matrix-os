import { Hono } from "hono";
import { RABBIT_ERROR_HTTP } from "@matrix-os/contracts/rabbits";
import { ChatAgentStore } from "../chat/agent-store.js";
import { defineStudioV2Port, type StudioV2ModuleContext, type StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { envRabbitFeatureGate, type RabbitFeatureGate } from "../rabbits/feature-gate.js";
import { assignedDesktopInput } from "../work-computers/desktop-input.js";
import { startRabbits } from "./rabbits.js";

/** Without an owner database, rabbits answer 503 `unavailable`, never 404 (2780 interfaces). */
function unavailableRoutes(): Hono {
  const routes = new Hono();
  const answer = (context: import("hono").Context) => {
    context.header("Cache-Control", "private, no-store");
    return context.json({ code: "unavailable", message: RABBIT_ERROR_HTTP.unavailable.message }, 503);
  };
  routes.all("/api/rabbits", answer);
  routes.all("/api/rabbits/*", answer);
  return routes;
}

/**
 * WS-6 Rabbits in the Studio v2 composer (STUDIO_V2_MODULES). Runs after bot
 * services start; uses its own agent-store handle over the same files and
 * owner lock (no second temp-file sweeper: the chat store owns that).
 */
/** WS-2's flag reader (D25), provided through the composer ports. */
const FEATURE_GATE_PORT = defineStudioV2Port<{ isEnabled(flag: string): Promise<boolean> }>("public-api.featureGate");

export async function startRabbitsStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const envGate = envRabbitFeatureGate(ctx.env);
  // Read the port lazily, at request time; the env stub (fail closed) only when no port is provided.
  const featureGate: RabbitFeatureGate = {
    isEnabled: (flag) => ctx.ports.get(FEATURE_GATE_PORT)?.isEnabled(flag) ?? envGate.isEnabled(flag),
  };
  if (!ctx.chatKysely) {
    ctx.app.route("/", unavailableRoutes());
    return {};
  }
  const runtime = await startRabbits({
    ownerDb: ctx.chatKysely,
    homePath: ctx.homePath,
    ...(ctx.osViewState && ctx.env.MATRIX_RUNTIME_SLOT && ctx.env.MATRIX_MACHINE_ID ? { destination: {
      machineId: ctx.env.MATRIX_MACHINE_ID, name: ctx.env.MATRIX_COMPUTER_LABEL?.trim().slice(0, 80) || undefined,
      control: Boolean(ctx.env.UPGRADE_TOKEN && ctx.env.MATRIX_SUBSTRATE !== "owned" && ctx.env.MATRIX_PREVIEW_RUNTIME !== "true"),
      ownerIds: ctx.ownerIds, desktop: ctx.osViewState, runtimeSlot: ctx.env.MATRIX_RUNTIME_SLOT,
    } } : {}),
    agents: new ChatAgentStore({ homePath: ctx.homePath, db: ctx.chatKysely }),
    ...(ctx.botServices ? { bots: ctx.botServices } : {}),
    getPrincipal: (context) => ctx.requirePrincipal(context),
    env: ctx.env,
    featureGate,
  });
  try {
    ctx.app.route("/", runtime.routes);
    if (ctx.osViewState) ctx.app.route("/", assignedDesktopInput(ctx.env, ctx.osViewState, () => featureGate.isEnabled("studio_v2_rabbits")));
    runtime.registerOperations(ctx.botServices?.interactions && ctx.admitBotContinuation ? {
      interactions: ctx.botServices.interactions, admitContinuation: ctx.admitBotContinuation,
    } : undefined);
    if (ctx.organizationPrecondition) runtime.registerEmployeeReads(ctx.organizationPrecondition);
  } catch (error: unknown) {
    // The composer refuses routes once this start has outlived its deadline (a slow migration). It gets no handle
    // from a start that throws, so the runtime built above (sweeper, run-admission callback) is closed here.
    try {
      await runtime.close();
    } catch (closeError: unknown) {
      console.warn("[rabbits] unmounted runtime failed to close", closeError instanceof Error ? closeError.name : "UnknownError");
    }
    throw error;
  }
  return { close: runtime.close };
}
