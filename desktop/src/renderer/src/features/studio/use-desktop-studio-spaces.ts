import { useMemo, useState } from "react";
import { createStudioSpacesController, useStudioSpaces } from "@matrix-os/ui/studio";
import { createSessionMatrixClient } from "../../lib/matrix-client";
import { useConnection } from "../../stores/connection";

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
