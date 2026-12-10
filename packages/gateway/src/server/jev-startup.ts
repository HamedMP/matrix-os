import { createFundedAiRouteReadinessClient } from "../funded-ai-route-readiness-client.js";
import { initializeJevRuntime } from "../jev/runtime.js";
import { createProductionJevInboxRuntime } from "../jev/inbox-production.js";
import type { AgentRuntimeSource } from "../agent-config/service.js";
import type { ProviderSettingsStore } from "../ai-providers/provider-settings-store.js";

type InitOptions = Parameters<typeof initializeJevRuntime>[0];
type InboxOptions = Parameters<typeof createProductionJevInboxRuntime>[0];
type FundedAiRuntimeConfig = Parameters<typeof createFundedAiRouteReadinessClient>[0];
type ChatAgentLookup = { get(scope: { type: "personal"; ownerId: string }, agentId: string): ReturnType<InboxOptions["getAgent"]> };

export interface GatewayJevInput {
  homePath: string;
  db: InitOptions["db"];
  databaseUrl: string | undefined;
  credentialProvider: InitOptions["credentialProvider"];
  fundedAiRuntimeConfig: FundedAiRuntimeConfig | null | undefined;
  /** MATRIX_USER_ID (trimmed here); no owner, no inbox runtime. */
  ownerId: string | undefined;
  // Assigned after this runs in server.ts: read only when the inbox calls them.
  providerSettings: () => ProviderSettingsStore | undefined;
  hermes: () => AgentRuntimeSource;
  agents: () => ChatAgentLookup | null | undefined;
  summary: InboxOptions["summary"];
  internalBaseUrl: InboxOptions["internalBaseUrl"];
  machineToken: InboxOptions["machineToken"];
  platformDb: InboxOptions["db"];
  pipedream: InboxOptions["pipedream"];
}

/**
 * Jev's startup (moved out of server.ts, unchanged): the Jev runtime, then the owner's production inbox runtime, which
 * keeps recipe authority, transport, launch policy and route composition in jev/inbox-production. An init failure
 * leaves Jev off (logged by error name) instead of stopping the gateway.
 */
export async function startGatewayJev(input: GatewayJevInput) {
  let jevRuntime: Awaited<ReturnType<typeof initializeJevRuntime>> = null;
  try {
    jevRuntime = await initializeJevRuntime({
      db: input.db,
      databaseUrl: input.db ? input.databaseUrl : undefined,
      credentialProvider: input.credentialProvider,
      fundedRuntimeEnabled: Boolean(input.fundedAiRuntimeConfig),
    });
  } catch (error) {
    console.error("[jev] Failed to initialize:", error instanceof Error ? error.name : "UnknownError");
  }
  const jevService = jevRuntime?.service ?? null;
  const ownerId = input.ownerId?.trim();
  const config = input.fundedAiRuntimeConfig;
  const jevInboxRuntime = ownerId ? createProductionJevInboxRuntime({
    homePath: input.homePath, ownerId, fundedOwnerId: config?.identity.ownerId,
    settings: { getSnapshot: (options) => {
      const store = input.providerSettings();
      if (!store) throw new Error("Provider settings are unavailable");
      return store.getSnapshot(options);
    } },
    runtimeSource: Object.assign((signal: AbortSignal) => input.hermes()(signal), { invalidate: () => input.hermes().invalidate?.() }),
    getAgent: (owner, agentId) => input.agents()?.get({ type: "personal", ownerId: owner }, agentId) ?? Promise.resolve(null),
    service: jevService, batchStore: jevRuntime?.batchStore, summary: input.summary,
    routes: config ? createFundedAiRouteReadinessClient(config) : undefined,
    internalBaseUrl: input.internalBaseUrl, machineToken: input.machineToken, db: input.platformDb, pipedream: input.pipedream,
  }) : null;
  return { jevService, jevRuntime, jevInboxRuntime };
}
