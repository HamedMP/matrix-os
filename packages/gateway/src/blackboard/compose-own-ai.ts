/**
 * The owner's own subscriptions for compose, through App AI (spec 2797 →
 * "Models and cost reuse what Matrix already has"). The composer is App AI's
 * OS-core caller `blackboard`: the owner's app AI policy, the exact route
 * catalog (Provider V3 plus Settings), each completion's account proof and
 * its revalidation all apply, and an owner who revokes `blackboard` removes
 * these routes. Only logins whose completion takes a compose-sized prompt are
 * offered: the Codex login (ChatGPT subscription) and the Claude login.
 */
import type { AppAiRequest, AppAiResult, AppAiRoutes } from "@matrix-os/contracts";
import type { OwnComposeRoute, OwnComposeRoutes } from "./compose-routing.js";

export const COMPOSE_APP_AI_CALLER = "blackboard";
const SINGLE_SHOT_SOURCES = new Set(["owner_openai_profile", "owner_claude_profile"]);
const MAX_ROUTES = 16;

export interface ComposeOwnAi {
  routes(signal: AbortSignal): Promise<OwnComposeRoutes>;
  complete(input: { selection: OwnComposeRoute; prompt: string; signal: AbortSignal }): Promise<string>;
}

function selection(route: OwnComposeRoute): OwnComposeRoute {
  return { harnessId: route.harnessId, accountId: route.accountId, accessSourceId: route.accessSourceId, modelId: route.modelId };
}

function same(a: OwnComposeRoute, b: OwnComposeRoute): boolean {
  return a.harnessId === b.harnessId && a.accountId === b.accountId && a.accessSourceId === b.accessSourceId && a.modelId === b.modelId;
}

export function composeOwnAi(appAi: {
  discover(app: string, signal: AbortSignal): Promise<AppAiRoutes>;
  generate(request: AppAiRequest, signal: AbortSignal): Promise<AppAiResult>;
}): ComposeOwnAi {
  return {
    async routes(signal) {
      const catalog = await appAi.discover(COMPOSE_APP_AI_CALLER, signal);
      const routes = catalog.routes
        .filter((route) => route.availability === "available" && SINGLE_SHOT_SOURCES.has(route.accessSourceId))
        .slice(0, MAX_ROUTES).map(selection);
      const active = catalog.defaultRoute ? routes.find((route) => same(route, catalog.defaultRoute!)) ?? null : null;
      return { routes, active };
    },
    async complete({ selection: route, prompt, signal }) {
      if (!SINGLE_SHOT_SOURCES.has(route.accessSourceId)) throw new Error("Compose route unavailable");
      return (await appAi.generate({ app: COMPOSE_APP_AI_CALLER, prompt, route: selection(route) }, signal)).text;
    },
  };
}
