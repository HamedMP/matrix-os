import type { SidebarSpaceItemFact } from "@matrix-os/ui/studio/model";
import type { LocalTerminalFact } from "../../../../shared/local-terminals";
import { useMemo, useState } from "react";
import { createStudioSpacesController, useStudioSpaces } from "@matrix-os/ui/studio";
import { createSessionMatrixClient } from "../../lib/matrix-client";
import { useConnection } from "../../lib/studio-terminal-host";

/** One owner collection per Desktop Studio mount, authorized by the current native session. */
export function useDesktopStudioSpaces() {
  const [controller] = useState(createStudioSpacesController);
  const api = useConnection((state) => state.api);
  const ownerId = useConnection((state) => state.status === "signed-in" ? state.userId : null);
  const platformHost = useConnection((state) => state.platformHost);
  const authGeneration = useConnection((state) => state.authGeneration);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authorityKey = ownerId && platformHost && runtimeSlot
    ? JSON.stringify([ownerId, platformHost, authGeneration, runtimeSlot]) : null;
  const client = useMemo(() => authorityKey && runtimeSlot && api && typeof api.forSession === "function"
    ? createSessionMatrixClient(api, { authGeneration, runtimeSlot }).studio?.spaces ?? null
    : null, [api, authorityKey, authGeneration, runtimeSlot]);
  const snapshot = useStudioSpaces(controller, authorityKey, client);
  return { controller, snapshot, authorityKey };
}

/** Native launch evidence follows the exact core address and creation. */
export function bindNativeSpaceLaunch(
  items: readonly SidebarSpaceItemFact[], facts: ReadonlyMap<string, LocalTerminalFact>,
): SidebarSpaceItemFact[] {
  return items.map((record) => {
    const { item } = record;
    if (item.kind !== "native-terminal") return record;
    const fact = facts.get(item.address);
    if (!fact || fact.finished || fact.createdAtMs !== item.createdAtMs || !fact.launch) return record;
    const { cwd, repoKey } = fact.launch;
    return { ...record, launch: { item, folder: { computer: item.computer, path: cwd }, ...(repoKey ? { repoKey } : {}) } };
  });
}
