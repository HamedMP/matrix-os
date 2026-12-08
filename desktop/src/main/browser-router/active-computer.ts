export interface RoutedPartitions {
  partitionFor(runtimeSlot: string): Promise<string>;
  /** A tab's hold on the computer's route; the route closes when its last tab releases (see `BrowserRouter.acquire`). */
  acquire?(runtimeSlot: string): Promise<{ partition: string; release(): void }>;
}

/**
 * Routed Browser tabs only for the active computer. The platform routes a request by
 * the credential's runtime before the requested one, so a ticket for another computer
 * would be served by the active one and its pages would browse the wrong network.
 * Other computers fail closed until WS-3 gives each computer its own credential (#4193).
 */
export function activeComputerOnly(router: RoutedPartitions, getActiveSlot: () => string | null): RoutedPartitions {
  const checked = (runtimeSlot: string) => {
    const active = getActiveSlot();
    if (!active || active !== runtimeSlot) throw new Error("Routed browsing is only available on the active computer");
  };
  const acquire = router.acquire?.bind(router);
  return {
    async partitionFor(runtimeSlot) {
      checked(runtimeSlot);
      return router.partitionFor(runtimeSlot);
    },
    ...(acquire ? {
      async acquire(runtimeSlot: string) {
        checked(runtimeSlot);
        return acquire(runtimeSlot);
      },
    } : {}),
  };
}
