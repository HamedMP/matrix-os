import { POSTHOG_OAUTH_SERVICE_ID } from "@matrix-os/contracts/integration-marketplace";
import { allowsPostHogRestScope, bindPostHogRestRegion, POSTHOG_REST_ACTIONS,
  POSTHOG_REST_REGION, POSTHOG_REST_PRESETS, postHogRestRegionForPreset } from "@matrix-os/contracts/posthog-rest-integration";
import type { PostHogRestConnectChoice } from "./posthog-rest-connect-choice.js";
import type { ManagedMcpPresetBroker } from "./granola-preset-broker.js";
import type { PostHogRestOAuth, PostHogRestStore } from "./posthog-rest-oauth.js";
import { planPostHogRestAction, PostHogRestError, runPostHogRestAction } from "./posthog-rest.js";

type RestCall = { userId: string; connectionId: string; actionId: string; params?: Record<string, unknown>; signal?: AbortSignal };

export function createPostHogRestBroker({ db, oauth, fetcher, assertAllowed, choice }: {
  db: PostHogRestStore;
  oauth: PostHogRestOAuth;
  fetcher?: typeof fetch;
  choice?: PostHogRestConnectChoice;
  assertAllowed(input: { userId: string; serverUrl: string; toolName: string }): Promise<void>;
}) {
  async function callApproved(input: RestCall, approvedRevision?: number) {
    const { userId, connectionId, actionId, signal } = input;
    const plan = planPostHogRestAction(actionId, input.params);
    const preset = POSTHOG_REST_PRESETS[plan.region];
    const row = await db.getCustomMcpServerForBroker(connectionId, userId);
    if (!row || row.id !== connectionId || row.user_id !== userId || row.preset_id !== preset.id || row.url !== preset.origin || row.status !== "ready") {
      throw new PostHogRestError("forbidden");
    }
    await assertAllowed({ userId, serverUrl: preset.origin, toolName: actionId });
    const revision = approvedRevision ?? row.revision;
    const grant = await oauth.resolveGrant(userId, connectionId, plan.region, revision);
    if (approvedRevision !== undefined && grant.revision !== approvedRevision) throw new PostHogRestError("forbidden");
    async function confirm() {
      const current = await db.getCustomMcpServerForBroker(connectionId, userId);
      if (!current || current.id !== connectionId || current.user_id !== userId || current.revision !== grant.revision
        || current.status !== "ready" || current.preset_id !== preset.id || current.url !== preset.origin) throw new PostHogRestError("forbidden");
      if (current.revision !== row?.revision) await assertAllowed({ userId, serverUrl: preset.origin, toolName: actionId });
    }
    try {
      await confirm();
      return await runPostHogRestAction(plan, grant, fetcher, signal, confirm);
    } catch (error: unknown) {
      if (error instanceof PostHogRestError && error.code === "expired") await grant.markRejected();
      throw error;
    }
  }

  async function postHogRestRegion(userId: string, connectionId: string) {
    const row = await db.getCustomMcpServerForBroker(connectionId, userId);
    return row?.id === connectionId && row.user_id === userId ? postHogRestRegionForPreset(row.preset_id) : undefined;
  }

  async function regionalConnections(userId: string) {
    const regional = await Promise.all(POSTHOG_REST_REGION.options.map(async region => {
      const preset = POSTHOG_REST_PRESETS[region];
      const row = await db.getCustomMcpPresetForBroker(preset.id, userId);
      if (!row || row.user_id !== userId || row.preset_id !== preset.id || row.url !== preset.origin) return null;
      const scopes = [...oauth.grantedScopes(row, region)];
      return { id: row.id, service: POSTHOG_OAUTH_SERVICE_ID, account_label: row.name, account_email: null,
        scopes, status: row.status === "ready" ? scopes.length ? "active" : "action_required" : row.status,
        connected_at: row.discovered_at ?? row.created_at, last_used_at: null };
    }));
    return regional.filter(row => row !== null);
  }

  function withManaged(managed: ManagedMcpPresetBroker): ManagedMcpPresetBroker {
    // Discovery combines eligible actions. Dispatch still checks the exact selected account.
    async function postHogCapabilities(userId: string) {
      const [managedActions, regional] = await Promise.all([
        managed.listActionCapabilities?.(userId, POSTHOG_OAUTH_SERVICE_ID),
        regionalConnections(userId),
      ]);
      const capabilities: Record<string, readonly string[]> = { ...managedActions };
      for (const [id, action] of Object.entries(POSTHOG_REST_ACTIONS)) {
        if (!regional.some(row => row.status === "active" && allowsPostHogRestScope(row.scopes, action.scope))) continue;
        const name = id === "update_insight" ? "update_insight_metadata" : id;
        const params = Object.keys(action.schema.shape).filter(key => key !== "region");
        capabilities[name] = [...new Set([...(capabilities[name] ?? []), ...params])];
      }
      return capabilities;
    }
    return {
      ...managed,
      isPostHogRestAvailable: oauth.configured,
      postHogRestRegion,
      ...(choice ? { postHogConsent: {
        origin: () => choice.origin,
        render: choice.render,
        authorize: async (owner, state, proof, method) => {
          const label = choice.authorize(owner, state, proof, method);
          if (method === "mcp") return managed.connect(owner, { id: POSTHOG_OAUTH_SERVICE_ID }, label);
          return { url: await oauth.start(owner, method, label) };
        },
      } } : {}),
      async listConnections(userId) {
        const [native, regional] = await Promise.all([managed.listConnections(userId), regionalConnections(userId)]);
        return [...native, ...regional];
      },
      async listActionCapabilities(userId, serviceId) {
        return serviceId === POSTHOG_OAUTH_SERVICE_ID ? postHogCapabilities(userId)
          : managed.listActionCapabilities?.(userId, serviceId) ?? null;
      },
      async listAvailableActions(userId, serviceId) {
        return serviceId === POSTHOG_OAUTH_SERVICE_ID ? Object.keys(await postHogCapabilities(userId))
          : managed.listAvailableActions(userId, serviceId);
      },
      async listAvailableActionParams(userId, serviceId) {
        return serviceId === POSTHOG_OAUTH_SERVICE_ID ? postHogCapabilities(userId)
          : managed.listAvailableActionParams(userId, serviceId);
      },
      async connect(userId, service, label, selection) {
        const postHog = service && typeof service === "object" && "id" in service && service.id === POSTHOG_OAUTH_SERVICE_ID;
        if (selection) {
          if (!postHog) throw new PostHogRestError("invalid");
          return { url: await oauth.start(userId, selection.postHogRegion, label) };
        }
        const chooser = postHog ? choice?.begin(userId, label) : null;
        return chooser ?? await managed.connect(userId, service, label);
      },
      async call(input) {
        if (!input.service || typeof input.service !== "object" || !("id" in input.service)
          || input.service.id !== POSTHOG_OAUTH_SERVICE_ID) return managed.call(input);
        const { connectionId, userId, params } = input;
        if (Object.hasOwn(params ?? {}, "region")) {
          if (!connectionId) throw new PostHogRestError("forbidden");
          return callApproved({ ...input, connectionId });
        }
        if (!connectionId) return managed.call(input);
        const region = await postHogRestRegion(userId, connectionId);
        if (!region) return managed.call(input);
        // Gallery and canonical callers may omit the region when they already name the exact regional grant.
        const actionId = input.actionId === "update_insight_metadata" ? "update_insight" : input.actionId;
        return callApproved({ userId, connectionId, actionId, params: bindPostHogRestRegion(region, params) });
      },
      async refresh(userId, connectionId) {
        const row = await db.getCustomMcpServerForBroker(connectionId, userId);
        const region = row && postHogRestRegionForPreset(row.preset_id);
        if (!region) return await managed.refresh?.(userId, connectionId) ?? null;
        await oauth.resolveGrant(userId, connectionId, region, row.revision, true);
        return POSTHOG_OAUTH_SERVICE_ID;
      },
      async rename(userId, connectionId, label) {
        const row = await db.getCustomMcpServerForBroker(connectionId, userId);
        if (row && await oauth.rename(userId, row, label)) return POSTHOG_OAUTH_SERVICE_ID;
        return await managed.rename?.(userId, connectionId, label) ?? null;
      },
      disconnect: async (userId, connectionId) => await oauth.disconnect(userId, connectionId) || await managed.disconnect(userId, connectionId),
    };
  }
  return { callApproved, withManaged, disconnect: oauth.disconnect };
}
