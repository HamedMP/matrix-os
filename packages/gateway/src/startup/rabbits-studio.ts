import { Hono } from "hono";
import { RABBIT_ERROR_HTTP } from "@matrix-os/contracts/rabbits";
import { ChatAgentStore } from "../chat/agent-store.js";
import type { StudioV2ModuleHandle, StudioV2StartupContext } from "../server/studio-v2-startup.js";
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
  routes.all("/api/v1/rabbits.*", answer);
  return routes;
}

/**
 * WS-6 Rabbits in the Studio v2 composer (STUDIO_V2_MODULES). Runs after bot
 * services start; uses its own agent-store handle over the same files and
 * owner lock (no second temp-file sweeper: the chat store owns that).
 */
export async function startRabbitsStudio(ctx: StudioV2StartupContext): Promise<StudioV2ModuleHandle> {
  if (!ctx.chatKysely) {
    ctx.app.route("/", unavailableRoutes());
    return {};
  }
  const runtime = await startRabbits({
    ownerDb: ctx.chatKysely,
    agents: new ChatAgentStore({ homePath: ctx.homePath, db: ctx.chatKysely }),
    ...(ctx.botServices ? { bots: ctx.botServices } : {}),
    getPrincipal: (context) => ctx.requirePrincipal(context),
    env: ctx.env,
  });
  ctx.app.route("/", runtime.routes);
  return { close: runtime.close };
}
