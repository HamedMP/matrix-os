import { POSTHOG_OAUTH_SERVICE_ID } from "@matrix-os/contracts/integration-marketplace";
import type { ManagedMcpPresetBroker } from "./granola-preset-broker.js";
export function createManagedPresetRouter(brokers: Readonly<Record<string, ManagedMcpPresetBroker>>): ManagedMcpPresetBroker {
  const select = (service: unknown) => {
    const id = service && typeof service === "object" ? (service as { id?: unknown }).id : undefined;
    if (typeof id !== "string" || !Object.hasOwn(brokers, id)) throw new Error("Integration unavailable");
    return brokers[id]!;
  };
  const unique = [...new Set(Object.values(brokers))];
  const updateConnection = async (operation: (broker: ManagedMcpPresetBroker) => Promise<string | null> | undefined) => {
    for (const broker of unique) {
      const serviceId = await operation(broker);
      if (serviceId) return serviceId;
    }
    return null;
  };
  return {
    postHogConsent: brokers[POSTHOG_OAUTH_SERVICE_ID]?.postHogConsent,
    isPostHogRestAvailable: region => brokers[POSTHOG_OAUTH_SERVICE_ID]?.isPostHogRestAvailable?.(region) ?? false,
    postHogRestRegion: async (userId, connectionId) => brokers[POSTHOG_OAUTH_SERVICE_ID]?.postHogRestRegion?.(userId, connectionId),
    isServiceAvailable: serviceId => brokers[serviceId]?.isServiceAvailable?.(serviceId) ?? true,
    refresh: (userId, connectionId) => updateConnection(broker => broker.refresh?.(userId, connectionId)),
    rename: (userId, connectionId, label) => updateConnection(broker => broker.rename?.(userId, connectionId, label)),
    listConnections: async userId => (await Promise.all(unique.map(b => b.listConnections(userId)))).flat(),
    listActionCapabilities: async (userId, serviceId) => brokers[serviceId]?.listActionCapabilities?.(userId, serviceId) ?? null,
    listAvailableActions: async (userId, serviceId) => brokers[serviceId]?.listAvailableActions(userId, serviceId) ?? null,
    listAvailableActionParams: async (userId, serviceId) => brokers[serviceId]?.listAvailableActionParams(userId, serviceId) ?? null,
    connect: (userId, service, label, selection) => selection
      ? select(service).connect(userId, service, label, selection)
      : select(service).connect(userId, service, label),
    call: input => select(input.service).call(input),
    disconnect: async (userId, connectionId) => {
      for (const b of unique) if (await b.disconnect(userId, connectionId)) return true;
      return false;
    },
  };
}

/** Mount the routes before the runtime brokers are initialized. */
export function createDeferredManagedPresetBroker(getBroker: () => ManagedMcpPresetBroker | undefined): ManagedMcpPresetBroker {
  function requireBroker() {
    const broker = getBroker();
    if (!broker) throw new Error("Managed MCP preset broker unavailable");
    return broker;
  }
  function requirePostHogConsent() {
    const consent = getBroker()?.postHogConsent;
    if (!consent) throw new Error("Integration unavailable");
    return consent;
  }

  return {
    isPostHogRestAvailable: region => getBroker()?.isPostHogRestAvailable?.(region) ?? false,
    postHogRestRegion: async (userId, connectionId) => getBroker()?.postHogRestRegion?.(userId, connectionId),
    postHogConsent: {
      origin: () => getBroker()?.postHogConsent?.origin(),
      render: (owner, state) => requirePostHogConsent().render(owner, state),
      authorize: (owner, state, proof, method) => requirePostHogConsent().authorize(owner, state, proof, method),
    },
    isServiceAvailable: serviceId => {
      const broker = getBroker();
      return Boolean(broker && (broker.isServiceAvailable?.(serviceId) ?? true));
    },
    refresh: (userId, connectionId) => getBroker()?.refresh?.(userId, connectionId) ?? Promise.resolve(null),
    rename: (userId, connectionId, label) => getBroker()?.rename?.(userId, connectionId, label) ?? Promise.resolve(null),
    listConnections: userId => getBroker()?.listConnections(userId) ?? Promise.resolve([]),
    listAvailableActions: (userId, serviceId) => getBroker()?.listAvailableActions(userId, serviceId) ?? Promise.resolve(null),
    listAvailableActionParams: (userId, serviceId) => getBroker()?.listAvailableActionParams(userId, serviceId) ?? Promise.resolve(null),
    connect: (userId, service, label, selection) => selection
      ? requireBroker().connect(userId, service, label, selection)
      : requireBroker().connect(userId, service, label),
    call: input => requireBroker().call(input),
    disconnect: (userId, connectionId) => getBroker()?.disconnect(userId, connectionId) ?? Promise.resolve(false),
  };
}
