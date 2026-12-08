export interface RoutedPartitions {
  partitionFor(runtimeSlot: string): Promise<string>;
}

/**
 * Routed Browser tabs only for the active computer. The platform routes a request by
 * the credential's runtime before the requested one, so a ticket for another computer
 * would be served by the active one and its pages would browse the wrong network.
 * Other computers fail closed until WS-3 gives each computer its own credential (#4193).
 */
export function activeComputerOnly(router: RoutedPartitions, getActiveSlot: () => string | null): RoutedPartitions {
  return {
    async partitionFor(runtimeSlot) {
      const active = getActiveSlot();
      if (!active || active !== runtimeSlot) throw new Error("Routed browsing is only available on the active computer");
      return router.partitionFor(runtimeSlot);
    },
  };
}
