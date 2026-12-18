import { postHogRestRegionForPreset } from "@matrix-os/contracts/posthog-rest-integration";
import { MANAGED_INTEGRATIONS } from "@matrix-os/contracts/managed-integrations";

interface SelectedPreset { id: string; user_id: string; preset_id: string | null }
interface PostHogReconnect { serverId: string; expectedEncryptedCredentials: string; encryptedCredentials: string }
interface OAuthFlow {
  start(userId: string, serverId: string, options?: { scopes?: readonly string[] }): Promise<string>;
  complete(state: string, code: string,
    activatePostHog?: (revision: number, replacement: PostHogReconnect) => Promise<number>): Promise<{ serverId: string; revision?: number }>;
}

/** Shared lifecycle for raw MCP routes, reviewed connectors and account deletion. */
export function createManagedPresetLifecycle(options: {
  db: { getCustomMcpServerForBroker(serverId: string, userId: string): Promise<SelectedPreset | null> };
  oauth: OAuthFlow;
  bokioOAuth: OAuthFlow;
  bokioBroker: { disconnect(userId: string, connectionId: string): Promise<boolean> };
  figmaOAuth?: Pick<OAuthFlow, "complete">;
  figmaBroker?: { disconnect(userId: string, connectionId: string): Promise<boolean> };
  postHogRestOAuth?: Pick<OAuthFlow, "complete">;
  postHogRestBroker?: { disconnect(userId: string, connectionId: string): Promise<boolean> };
  activatePreset(input: { userId: string; presetId: string; allowedTools: readonly string[]; requiredTools: readonly string[]; expectedRevision: number;
    postHogReconnect?: PostHogReconnect }): Promise<unknown>;
  decodeState(state: string): { kind?: unknown; userId?: unknown };
}) {
  return {
    oauth: {
      start: async (userId: string, serverId: string) => {
        const row = await options.db.getCustomMcpServerForBroker(serverId, userId);
        if (!row || row.user_id !== userId || row.id !== serverId) throw new Error("Integration account unavailable");
        if (row.preset_id === "bokio") return options.bokioOAuth.start(userId, serverId);
        if (row.preset_id === "figma_rest" || postHogRestRegionForPreset(row.preset_id)) throw new Error("Integration account unavailable");
        const preset = row.preset_id && Object.hasOwn(MANAGED_INTEGRATIONS, row.preset_id)
          ? MANAGED_INTEGRATIONS[row.preset_id] : undefined;
        return preset?.scopes
          ? options.oauth.start(userId, serverId, { scopes: preset.scopes })
          : options.oauth.start(userId, serverId);
      },
      complete: async (state: string, code: string) => {
        const decoded = options.decodeState(state);
        if (decoded.kind === "figma_rest") {
          if (!options.figmaOAuth) throw new Error("Integration account unavailable");
          return options.figmaOAuth.complete(state, code);
        }
        if (decoded.kind === "bokio") return options.bokioOAuth.complete(state, code);
        if (decoded.kind === "posthog_rest") {
          if (!options.postHogRestOAuth) throw new Error("Integration account unavailable");
          return options.postHogRestOAuth.complete(state, code);
        }
        if (decoded.kind === "posthog_reconnect") {
          const userId = decoded.userId;
          const preset = MANAGED_INTEGRATIONS.posthog_oauth;
          if (typeof userId !== "string" || !preset) throw new Error("Integration account unavailable");
          return options.oauth.complete(state, code, async (expectedRevision, postHogReconnect) => {
            const active = await options.activatePreset({ userId, presetId: preset.id, expectedRevision, postHogReconnect,
              allowedTools: [...new Set(Object.values(preset.actions).flatMap(action => [...action.tools]))], requiredTools: [] });
            if (!active || typeof active !== "object" || !("revision" in active) || typeof active.revision !== "number"
              || active.revision !== expectedRevision + 1) throw new Error("Integration account unavailable");
            return active.revision;
          });
        }
        const result = await options.oauth.complete(state, code);
        if (typeof decoded.userId !== "string") throw new Error("Integration account unavailable");
        const row = await options.db.getCustomMcpServerForBroker(result.serverId, decoded.userId);
        const preset = row?.preset_id && Object.hasOwn(MANAGED_INTEGRATIONS, row.preset_id)
          ? MANAGED_INTEGRATIONS[row.preset_id] : undefined;
        if (preset && !Number.isSafeInteger(result.revision)) throw new Error("Integration account unavailable");
        if (preset) await options.activatePreset({ userId: decoded.userId, presetId: preset.id,
          allowedTools: [...new Set(Object.values(preset.actions).flatMap(action => [...action.tools]))], requiredTools: [], expectedRevision: result.revision! });
        return result;
      },
    },
    removeManagedPreset: async (userId: string, row: SelectedPreset, _runtimeDestroyed: boolean): Promise<boolean> => {
      if (row.user_id !== userId) throw new Error("Integration account unavailable");
      if (row.preset_id === "figma_rest") {
        if (!await options.figmaBroker?.disconnect(userId, row.id)) throw new Error("Integration account unavailable");
        return true;
      }
      if (postHogRestRegionForPreset(row.preset_id)) {
        if (!await options.postHogRestBroker?.disconnect(userId, row.id)) throw new Error("Integration account unavailable");
        return true;
      }
      if (row.preset_id !== "bokio") return false;
      // Bokio REST credentials never create a runtime MCP projection. Its own
      // disconnect revokes the exact company grant before revision-fenced deletion.
      if (!await options.bokioBroker.disconnect(userId, row.id)) throw new Error("Integration account unavailable");
      return true;
    },
  };
}
