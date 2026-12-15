import type { AppAiRouteSelection, AppAiRoutes } from "@matrix-os/contracts";

/** Matrix AI's managed default (AGENTS.md: "Managed default is DeepSeek V4.1 Flash"). */
const MANAGED_DEFAULT_MODEL = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";

/**
 * The composer's "auto" model (spec 2797): the owner's default route, else
 * Matrix AI's managed default, else the first available route. The bridge
 * refuses a request that names no route when no default is set.
 */
export function chooseComposeRoute(catalog: AppAiRoutes): AppAiRouteSelection | null {
  if (catalog.defaultRoute) return catalog.defaultRoute;
  const available = catalog.routes.filter((route) => route.availability === "available");
  const pick = available.find((route) => route.harnessId === "matrix_ai" && route.modelId === MANAGED_DEFAULT_MODEL) ?? available[0];
  if (!pick) return null;
  const { harnessId, accountId, accessSourceId, modelId } = pick;
  return { harnessId, accountId, accessSourceId, modelId };
}
