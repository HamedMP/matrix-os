import { MANAGED_INTEGRATIONS, availableManagedActions, planManagedOAuthAction, managedActionCapabilities } from "./managed-oauth-presets.js";
import type { ManagedWriteAuthorization } from "@matrix-os/contracts/managed-integrations";
import { POSTHOG_OAUTH_SERVICE_ID } from "@matrix-os/contracts/integration-marketplace";
import type { ManagedMcpPresetBroker, GranolaPresetRuntime } from "./granola-preset-broker.js";

type PresetRow = NonNullable<Awaited<ReturnType<GranolaPresetRuntime["getPreset"]>>> & {
  revision?: number;
  postHogConnectionId?: string;
};

interface Runtime extends Omit<GranolaPresetRuntime, "callSelectedTool"> {
  getPreset(userId: string, presetId: string): Promise<PresetRow | null>;
  getPresetWriteAuthorization?(userId: string, presetId: string): Promise<ManagedWriteAuthorization>;
  callManagedPresetTool(input: { userId: string; serverId: string; presetId: string; toolName: string; projectId?: number; expectedRevision?: number; arguments: Record<string, unknown> }): Promise<unknown>;
  remove(userId: string, serverId: string, expectedRevision?: number): Promise<void>;
}
export function createManagedOAuthPresetBroker(deps: {
  broker: Runtime;
  oauth: {
    start(userId: string, serverId: string, options?: { scopes?: readonly string[]; managedWriteAccess?: boolean }): Promise<string>;
    refresh?(userId: string, serverId: string, expectedRevision?: number): Promise<void>;
  };
}): ManagedMcpPresetBroker {
  const preset = (service: unknown) => {
    const id = service && typeof service === "object" ? (service as { id?: unknown }).id : undefined;
    if (typeof id !== "string" || !Object.hasOwn(MANAGED_INTEGRATIONS, id)) throw new Error("Integration unavailable");
    return MANAGED_INTEGRATIONS[id]!;
  };
  const ready = async (userId: string, serviceId: string) => {
    const p = MANAGED_INTEGRATIONS[serviceId];
    if (!p) return null;
    const row = await deps.broker.getPreset(userId, p.id);
    if (!row) return null;
    // Keep Core and projection IDs stable. Only the Connect Apps reference
    // follows a fresh hosted grant; pin that selection through dispatch.
    const hosted = p.id === POSTHOG_OAUTH_SERVICE_ID;
    return { ...row, connectionId: hosted ? row.postHogConnectionId ?? row.id : row.id,
      expectedRevision: hosted ? row.revision : undefined };
  };
  const authorization = async (userId: string, serviceId: string): Promise<ManagedWriteAuthorization> =>
    deps.broker.getPresetWriteAuthorization ? deps.broker.getPresetWriteAuthorization(userId, serviceId) : { enabled: false, scopes: [] };
  return {
    listConnections: async userId => {
      const rows = await Promise.all(Object.values(MANAGED_INTEGRATIONS).map(async p => {
        const row = await ready(userId, p.id);
        if (!row) return null;
        const grant = await authorization(userId, p.id);
        const status = row.status === "ready"
          ? (availableManagedActions(p.id, row.tools, grant).length ? "active" : "action_required")
          : row.status;
        return {
          id: row.connectionId,
          service: p.id,
          account_label: p.name,
          account_email: null,
          scopes: [...grant.scopes],
          status,
          connected_at: row.discovered_at ?? row.created_at,
          last_used_at: null,
        };
      }));
      return rows.filter((row): row is NonNullable<typeof row> => row !== null);
    },
    listActionCapabilities: async (userId, serviceId) => {
      const row = await ready(userId, serviceId);
      return row?.status === "ready" ? managedActionCapabilities(serviceId, row.tools, await authorization(userId, serviceId)) : {};
    },
    listAvailableActions: async (userId, serviceId) => {
      if (!MANAGED_INTEGRATIONS[serviceId]) return null;
      const row = await ready(userId, serviceId);
      return row?.status === "ready" ? availableManagedActions(serviceId, row.tools, await authorization(userId, serviceId)) : [];
    },
    listAvailableActionParams: async (userId, serviceId) => {
      const row = await ready(userId, serviceId);
      if (row?.status !== "ready") return null;
      return managedActionCapabilities(serviceId, row.tools, await authorization(userId, serviceId));
    },
    connect: async (userId, service) => {
      const p = preset(service);
      const row = await deps.broker.ensurePreset({ userId, presetId: p.id, name: p.name, url: p.url });
      return { url: await deps.oauth.start(userId, row.id, { scopes: [...new Set([...(p.scopes ?? []), ...(p.writeScopes ?? [])])], managedWriteAccess: true }) };
    },
    call: async ({ userId, service, actionId, params, connectionId }) => {
      const p = preset(service); const row = await ready(userId, p.id);
      if (!row || row.status !== "ready" || (connectionId && row.connectionId !== connectionId)) throw new Error("Integration account unavailable");
      const plan = planManagedOAuthAction(p.id, actionId, params, row.tools, await authorization(userId, p.id));
      return deps.broker.callManagedPresetTool({ userId, serverId: row.id, presetId: p.id, ...plan,
        ...(row.expectedRevision !== undefined ? { expectedRevision: row.expectedRevision } : {}) });
    },
    refresh: async (userId, connectionId) => {
      if (!deps.oauth.refresh) return null;
      for (const p of Object.values(MANAGED_INTEGRATIONS)) {
        const row = await ready(userId, p.id);
        if (row?.connectionId !== connectionId) continue;
        if (row.status !== "ready") throw new Error("Integration account unavailable");
        if (row.expectedRevision === undefined) await deps.oauth.refresh(userId, row.id);
        else await deps.oauth.refresh(userId, row.id, row.expectedRevision);
        return p.id;
      }
      return null;
    },
    disconnect: async (userId, connectionId) => {
      for (const p of Object.values(MANAGED_INTEGRATIONS)) {
        const row = await ready(userId, p.id);
        if (row?.connectionId !== connectionId) continue;
        if (row.expectedRevision === undefined) await deps.broker.remove(userId, row.id);
        else await deps.broker.remove(userId, row.id, row.expectedRevision);
        return true;
      }
      return false;
    },
  };
}
