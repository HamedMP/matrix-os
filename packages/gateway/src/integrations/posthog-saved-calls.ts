import { POSTHOG_OAUTH_SERVICE_ID } from "@matrix-os/contracts/integration-marketplace";

const actions = {
  list_projects: "list_projects",
  list_insights: "list_insights",
  get_insight: "get_insight",
  query: "query",
  create_insight: "create_insight",
  update_insight: "update_insight_metadata",
} as const;

type LegacyAction = keyof typeof actions;

export function savedPostHogAction(service: string, action: string) {
  if (service !== "posthog" || !Object.hasOwn(actions, action)) return undefined;
  return { service: POSTHOG_OAUTH_SERVICE_ID, action: actions[action as LegacyAction] };
}

export function postHogRebindRequired(action: string, hasRegion: boolean) {
  return {
    code: "integration_rebind_required",
    service: POSTHOG_OAUTH_SERVICE_ID,
    action,
    error: hasRegion
      ? "Select the connected OAuth account in the intended region and remove the saved region parameter."
      : "Select the connected OAuth account again and save its connection ID with this request.",
  };
}

export function savedPostHogParams(action: string, params: Record<string, unknown> | undefined) {
  // The legacy API used safe integer primary keys. The native schema's string
  // is the same decimal path segment. Leave other values for schema validation.
  const insightId = params?.insightId;
  if ((action === "get_insight" || action === "update_insight_metadata")
    && typeof insightId === "number" && Number.isSafeInteger(insightId) && insightId > 0) {
    return { ...params, insightId: String(insightId) };
  }
  return params;
}
