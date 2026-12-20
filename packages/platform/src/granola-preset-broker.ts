import type { PostHogConsentBroker, PostHogRestRegion } from "@matrix-os/contracts/posthog-rest-integration";
import {
  GRANOLA_PRESET,
  availableGranolaActions,
  planGranolaAction,
  supportedGranolaListParams,
} from "./granola-integration.js";

interface GranolaPresetRow {
  id: string;
  status: string;
  created_at: Date | string;
  discovered_at?: Date | string | null;
  tools: Array<{ name: string; inputSchema?: unknown }>;
}

export interface GranolaPresetRuntime {
  getPreset(userId: string, presetId: string): Promise<GranolaPresetRow | null>;
  ensurePreset(input: {
    userId: string;
    presetId: string;
    name: string;
    url: string;
  }): Promise<GranolaPresetRow>;
  activatePreset(input: {
    userId: string;
    presetId: string;
    allowedTools: readonly string[];
    requiredTools?: readonly string[];
  }): Promise<GranolaPresetRow>;
  callSelectedTool(input: {
    userId: string;
    serverId: string;
    toolName: string;
    arguments?: Record<string, unknown>;
  }): Promise<unknown>;
  callManagedPresetTool?(input: {
    userId: string; serverId: string; presetId: string; toolName: string;
    arguments?: Record<string, unknown>;
  }): Promise<unknown>;
  remove(userId: string, serverId: string): Promise<void>;
}

export interface GranolaOAuthRuntime {
  start(userId: string, serverId: string): Promise<string>;
}

export interface ManagedMcpPresetBroker {
  isServiceAvailable?(serviceId: string): boolean;
  isPostHogRestAvailable?(region: PostHogRestRegion): boolean;
  postHogRestRegion?(userId: string, connectionId: string): Promise<PostHogRestRegion | undefined>;
  postHogConsent?: PostHogConsentBroker;
  refresh?(userId: string, connectionId: string): Promise<string | null>;
  rename?(userId: string, connectionId: string, label: string): Promise<string | null>;
  listConnections(userId: string): Promise<Array<{
    id: string;
    service: string;
    account_label: string;
    account_email: null;
    scopes: string[];
    status: string;
    connected_at: Date | string;
    last_used_at: null;
  }>>;
  listActionCapabilities?(userId: string, serviceId: string): Promise<Record<string, readonly string[]> | null>;
  listAvailableActions(userId: string, serviceId: string): Promise<readonly string[] | null>;
  listAvailableActionParams(userId: string, serviceId: string): Promise<Record<string, readonly string[]> | null>;
  connect(userId: string, service: unknown, label?: string, selection?: { postHogRegion: PostHogRestRegion }): Promise<{ url: string }>;
  call(input: {
    userId: string;
    service: unknown;
    actionId: string;
    params?: Record<string, unknown>;
    connectionId?: string;
  }): Promise<unknown>;
  disconnect(userId: string, connectionId: string): Promise<boolean>;
}

function activationInput(userId: string) {
  return {
    userId,
    presetId: GRANOLA_PRESET.id,
    allowedTools: GRANOLA_PRESET.tools,
    requiredTools: GRANOLA_PRESET.requiredTools,
  };
}

export function createGranolaPresetBroker(dependencies: {
  broker: GranolaPresetRuntime;
  oauth: GranolaOAuthRuntime;
}): ManagedMcpPresetBroker {
  const { broker, oauth } = dependencies;
  return {
    listAvailableActionParams: async (userId, serviceId) => {
      if (serviceId !== GRANOLA_PRESET.id) return null;
      const row = await broker.getPreset(userId, GRANOLA_PRESET.id);
      if (!row || row.status !== "ready") return null;
      return { list_notes: supportedGranolaListParams(row.tools) };
    },
    listAvailableActions: async (userId, serviceId) => {
      if (serviceId !== GRANOLA_PRESET.id) return null;
      let row = await broker.getPreset(userId, GRANOLA_PRESET.id);
      if (!row) return null;
      if (row.status === "disabled") {
        try {
          row = await broker.activatePreset(activationInput(userId));
        } catch (error: unknown) {
          console.warn(
            "[granola] capability activation pending:",
            error instanceof Error ? error.message : String(error),
          );
          return [];
        }
      }
      return row.status === "ready" ? availableGranolaActions(row.tools) : [];
    },
    listConnections: async (userId) => {
      let row = await broker.getPreset(userId, GRANOLA_PRESET.id);
      if (!row) return [];
      if (row.status === "disabled") {
        try {
          row = await broker.activatePreset(activationInput(userId));
        } catch (error: unknown) {
          console.warn(
            "[granola] preset activation pending:",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      return [{
        id: row.id,
        service: GRANOLA_PRESET.id,
        account_label: GRANOLA_PRESET.name,
        account_email: null,
        scopes: [],
        status: row.status === "ready" ? "active" : row.status,
        connected_at: row.created_at,
        last_used_at: null,
      }];
    },
    connect: async (userId) => {
      const row = await broker.ensurePreset({
        userId,
        presetId: GRANOLA_PRESET.id,
        name: GRANOLA_PRESET.name,
        url: GRANOLA_PRESET.url,
      });
      return { url: await oauth.start(userId, row.id) };
    },
    call: async ({ userId, actionId, params, connectionId }) => {
      const row = await broker.activatePreset(activationInput(userId));
      if (connectionId && connectionId !== row.id) throw new Error("Integration account unavailable");
      const plan = planGranolaAction(actionId, params, row.tools);
      const results: unknown[] = [];
      for (const call of plan.calls) {
        const input = {
          userId,
          serverId: row.id,
          toolName: call.toolName,
          arguments: call.arguments,
        };
        results.push(await (broker.callManagedPresetTool
          ? broker.callManagedPresetTool({ ...input, presetId: GRANOLA_PRESET.id })
          : broker.callSelectedTool(input)));
      }
      return results[0];
    },
    disconnect: async (userId, connectionId) => {
      const row = await broker.getPreset(userId, GRANOLA_PRESET.id);
      if (!row || row.id !== connectionId) return false;
      await broker.remove(userId, connectionId);
      return true;
    },
  };
}
