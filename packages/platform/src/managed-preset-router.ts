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
