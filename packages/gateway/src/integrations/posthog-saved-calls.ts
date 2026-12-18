import { bindPostHogRestRegion, POSTHOG_REST_REGION, postHogRestAction, type PostHogRestRegion } from "@matrix-os/contracts/posthog-rest-integration";
import { POSTHOG_OAUTH_SERVICE_ID } from "@matrix-os/contracts/integration-marketplace";
import { resolveManagedIntegrationCall } from "./connection-selection.js";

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

export interface PostHogRestAccountLookup {
  isPostHogRestAvailable?(region: PostHogRestRegion): boolean;
  postHogRestRegion?(userId: string, connectionId: string): Promise<PostHogRestRegion | undefined>;
}

// Read tools get an account label from inventory. Resolve that exact label before choosing
// the schema. Legacy saved actions still need a persisted ID, even if their label matches.
export async function selectPostHogAgentRead(
  request: { service: string; action: string; label?: string; params?: Record<string, unknown> },
  userId: string, broker?: PostHogRestAccountLookup & {
    listConnections(id: string): Promise<readonly { id: string; service: string; account_label: string; status: string }[]>;
  },
) {
  const { service, action, label, params } = request;
  if (service !== POSTHOG_OAUTH_SERVICE_ID || !label || !broker?.postHogRestRegion
    || Object.hasOwn(params ?? {}, "region") || postHogRestAction(action)?.risk !== "read") return;
  return resolveManagedIntegrationCall({ service, label, listConnections: () => broker.listConnections(userId) });
}

export async function selectedPostHogRestAction(
  service: string,
  action: string,
  params: Record<string, unknown> | undefined,
  userId: string,
  connectionId: string | undefined,
  broker: PostHogRestAccountLookup | undefined,
) {
  if (service !== POSTHOG_OAUTH_SERVICE_ID) return undefined;
  const id = action === "update_insight_metadata" ? "update_insight" : action;
  const definition = postHogRestAction(id);
  if (!definition) return undefined;

  const accountRegion = connectionId ? await broker?.postHogRestRegion?.(userId, connectionId) : undefined;
  const requestedRegion = POSTHOG_REST_REGION.safeParse(params?.region);
  const configuredRegion = requestedRegion.success && broker?.isPostHogRestAvailable?.(requestedRegion.data)
    ? requestedRegion.data : undefined;
  const region = accountRegion ?? configuredRegion;
  if (!region) return undefined;
  const actionParams = !Object.hasOwn(params ?? {}, "region") ? bindPostHogRestRegion(region, params) : params;
  return { id, definition, region, params: actionParams };
}
