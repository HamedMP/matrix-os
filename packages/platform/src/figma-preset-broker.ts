import { FIGMA_ACTIONS, FIGMA_REST_PRESET, FIGMA_SERVICE_ID } from "@matrix-os/contracts/figma-integration";
import type { FigmaCredentialStore, FigmaOAuthManager } from "./figma-oauth.js";
import { FigmaConnectionError, requestFigma } from "./figma-rest.js";
import type { ManagedMcpPresetBroker } from "./granola-preset-broker.js";

type ActionId = keyof typeof FIGMA_ACTIONS;
type FigmaActionCall = { userId: string; actionId: string; params?: Record<string, unknown>; connectionId?: string; signal?: AbortSignal };

function requireFigma(service: unknown) {
  if (!service || typeof service !== "object" || !("id" in service) || service.id !== FIGMA_SERVICE_ID) {
    throw new FigmaConnectionError("invalid");
  }
}

function planAction(actionId: string, input: unknown) {
  if (!Object.hasOwn(FIGMA_ACTIONS, actionId)) throw new FigmaConnectionError("invalid");
  const id = actionId as ActionId;
  const spec = FIGMA_ACTIONS[id];
  const { fileKey } = spec.schema.parse(input ?? {});
  const url = new URL(`${FIGMA_REST_PRESET.url}/files/${fileKey}`);
  if (id === "get_file") {
    const { depth } = FIGMA_ACTIONS.get_file.schema.parse(input);
    if (depth !== undefined) url.searchParams.set("depth", String(depth));
  }
  if (id === "get_nodes") {
    const { ids } = FIGMA_ACTIONS.get_nodes.schema.parse(input);
    url.pathname += "/nodes";
    url.searchParams.set("ids", ids.join(","));
  }
  if (id === "list_comments" || id === "post_comment") url.pathname += "/comments";
  let body: string | undefined;
  if (id === "post_comment") {
    const { message, clientMeta } = FIGMA_ACTIONS.post_comment.schema.parse(input);
    body = JSON.stringify({ message, ...(clientMeta ? { client_meta: clientMeta } : {}) });
  }
  return { url, scope: spec.scope, body, method: body ? "POST" as const : "GET" as const };
}

export function createFigmaPresetBroker({ db, oauth, fetcher }: {
  db: FigmaCredentialStore;
  oauth: FigmaOAuthManager;
  fetcher?: typeof fetch;
}): ManagedMcpPresetBroker & { callApproved(input: FigmaActionCall, expectedRevision?: number): Promise<unknown> } {
  const rowForOwner = (userId: string) => db.getCustomMcpPresetForBroker(FIGMA_REST_PRESET.id, userId);
  async function callApproved({ userId, actionId, params, connectionId, signal }: FigmaActionCall, expectedRevision?: number) {
    const plan = planAction(actionId, params);
    const row = await rowForOwner(userId);
    if (!row || (connectionId && row.id !== connectionId) || !oauth.grantedScopes(row).includes(plan.scope)) {
      throw new FigmaConnectionError("unavailable");
    }
    const grant = await oauth.resolveGrant(userId, row.id, false, expectedRevision ?? row.revision);
    // Refresh may narrow the grant after Core has consumed the approval.
    if (expectedRevision !== undefined && grant.revision !== expectedRevision) {
      throw new FigmaConnectionError("conflict");
    }
    const current = await rowForOwner(userId);
    if (!current || current.id !== row.id || current.status !== "ready" || current.revision !== grant.revision || !grant.scopes.includes(plan.scope)) {
      throw new FigmaConnectionError("unavailable");
    }
    // A caller cancellation can settle before admission. After the provider
    // request starts, let the independently bounded write report its result.
    signal?.throwIfAborted();
    try {
      return await requestFigma({ ...plan, fetcher, maxBytes: 4 * 1024 * 1024,
        headers: { Authorization: `Bearer ${grant.accessToken}`, ...(plan.body ? { "Content-Type": "application/json" } : {}) } });
    } catch (error: unknown) {
      if (error instanceof FigmaConnectionError && error.code === "expired") await grant.markRejected();
      throw error;
    }
  }
  return {
    isServiceAvailable: serviceId => serviceId !== FIGMA_SERVICE_ID || oauth.configured,
    listConnections: async userId => {
      const row = await rowForOwner(userId);
      if (!row) return [];
      const scopes = [...oauth.grantedScopes(row)];
      return [{ id: row.id, service: FIGMA_SERVICE_ID, account_label: row.name,
        account_email: null, scopes, status: row.status === "ready" ? scopes.length ? "active" : "action_required" : row.status,
        connected_at: row.discovered_at ?? row.created_at, last_used_at: null }];
    },
    listAvailableActionParams: async () => null,
    listAvailableActions: async (userId, serviceId) => {
      if (serviceId !== FIGMA_SERVICE_ID) return null;
      const row = await rowForOwner(userId);
      const granted = row ? oauth.grantedScopes(row) : [];
      return Object.entries(FIGMA_ACTIONS).filter(([, action]) => granted.includes(action.scope)).map(([id]) => id);
    },
    connect: async (userId, service, label) => {
      requireFigma(service);
      return { url: await oauth.start(userId, label) };
    },
    call: (input) => {
      requireFigma(input.service);
      return callApproved(input);
    },
    callApproved,
    rename: async (userId, connectionId, label) => {
      const row = await rowForOwner(userId);
      if (!row || row.id !== connectionId) return null;
      await oauth.rename(userId, row.id, label);
      return FIGMA_SERVICE_ID;
    },
    refresh: async (userId, connectionId) => {
      const row = await rowForOwner(userId);
      if (!row || row.id !== connectionId) return null;
      await oauth.resolveGrant(userId, row.id, true);
      return FIGMA_SERVICE_ID;
    },
    disconnect: async (userId, connectionId) => {
      const row = await rowForOwner(userId);
      if (!row || row.id !== connectionId) return false;
      await oauth.disconnect(userId, row);
      return true;
    },
  };
}
