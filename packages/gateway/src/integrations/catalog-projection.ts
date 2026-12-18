import type { Context } from "hono";
import { POSTHOG_OAUTH_SERVICE_ID } from "@matrix-os/contracts/integration-marketplace";
import { MATRIX_MCP_RUN_CONTEXT_KEY } from "../chat/matrix-mcp-launch.js";
import type { ServiceAction, ServiceDefinition } from "./types.js";
import { INTEGRATION_READ_SCOPE_HEADER, hasIntegrationReadScope } from "./scope-provenance.js";

export function isScopedReadCatalogRequest(c: Context): boolean {
  const runContext = c.get(MATRIX_MCP_RUN_CONTEXT_KEY as never) as { scope?: string; integrationRead?: boolean } | undefined;
  return hasIntegrationReadScope(runContext)
    || c.req.header(INTEGRATION_READ_SCOPE_HEADER) === "read";
}

interface CatalogPresetBroker {
  isServiceAvailable?(serviceId: string): boolean;
  listActionCapabilities?(userId: string, serviceId: string): Promise<Record<string, readonly string[]> | null>;
  listAvailableActions?(userId: string, serviceId: string): Promise<readonly string[] | null>;
  listAvailableActionParams?(userId: string, serviceId: string): Promise<Record<string, readonly string[]> | null>;
}

function supportedParams(service: string, id: string, action: ServiceAction, supported: Record<string, readonly string[]>) {
  if (!Object.hasOwn(supported, id)) return action.params;
  const names = supported[id] ?? [];
  const params = Object.fromEntries(Object.entries(action.params).filter(([name]) => names.includes(name)));
  if (service !== POSTHOG_OAUTH_SERVICE_ID) return params;
  // Discovery combines transports. Keep hosted validation strict and describe conditional fields.
  if (id === "list_projects") {
    if (names.includes("limit")) params.limit = { type: "number", minimum: 1, maximum: 100, description: "Regional REST accounts only." };
    if (names.includes("offset")) params.offset = { type: "number", minimum: 0, maximum: 100_000, description: "Regional REST accounts only." };
  }
  if ((id === "get_insight" || id === "list_insights") && params.projectId) {
    params.projectId = { ...params.projectId, description: "Required for regional REST accounts." };
  }
  return params;
}

/** Resolve advertised actions without expanding a scoped read bearer into preset or write authority. */
export async function projectIntegrationCatalog(options: {
  services: readonly ServiceDefinition[];
  uid: string | null;
  capabilityIdentityFailed: boolean;
  authoritative: boolean;
  readOnly: boolean;
  presetBroker?: CatalogPresetBroker;
  logoUrl(service: ServiceDefinition): string;
}): Promise<ServiceDefinition[]> {
  const { services, uid, capabilityIdentityFailed, authoritative, readOnly, presetBroker, logoUrl } = options;
  const managed = (service: ServiceDefinition) => service.connectorKind === "mcp_preset" || service.connectorKind === "managed_oauth";
  const eligible = services.filter(service => !managed(service) || (presetBroker && presetBroker.isServiceAvailable?.(service.id) !== false));
  return Promise.all(eligible.map(async (service) => {
    let actions = readOnly
      ? Object.fromEntries(Object.entries(service.actions).filter(([, action]) => action.risk === "read"))
      : service.actions;
    if (capabilityIdentityFailed && managed(service)) {
      actions = {};
    } else if (uid && managed(service) && presetBroker?.listAvailableActions) {
      try {
        const capabilities = await presetBroker.listActionCapabilities?.(uid, service.id);
        const availableActions = capabilities ? Object.keys(capabilities) : await presetBroker.listAvailableActions(uid, service.id);
        if (availableActions) {
          actions = Object.fromEntries(
            Object.entries(actions).filter(([actionId]) => availableActions.includes(actionId)),
          );
          if (presetBroker.listAvailableActionParams) {
            const supported = capabilities ?? await presetBroker.listAvailableActionParams(uid, service.id);
            if (supported) actions = Object.fromEntries(Object.entries(actions).map(([id, action]) => [id, {
              ...action, params: supportedParams(service.id, id, action, supported),
            }]));
          }
        } else if (authoritative) {
          actions = {};
        }
      } catch (err: unknown) {
        console.warn(
          `[integrations] ${service.id} capability projection failed:`,
          err instanceof Error ? err.message : String(err),
        );
        actions = {};
      }
    }
    return { ...service, actions, logoUrl: logoUrl(service) };
  }));
}
