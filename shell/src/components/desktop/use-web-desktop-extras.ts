"use client";

import { useEffect, useMemo, useState } from "react";
import {
  createDesktopExtrasClient,
  createFetchDesktopExtrasTransport,
  useDesktopExtras,
  type DesktopExtrasHandle,
} from "@matrix-os/ui/desktop";
import { getGatewayUrl } from "@/lib/gateway";
import { useSocket } from "@/hooks/useSocket";

/**
 * The owner's Desktop preferences on Web Desktop. Reloads on every committed
 * `os-view:changed`, so Web and Electron converge on the same revision. When the
 * gateway answers 503 (the `studio_v2_ws9` gate is off) the status is
 * `unavailable` and the Desktop keeps today's menus.
 */
export function useWebDesktopExtras(): DesktopExtrasHandle {
  const { subscribe } = useSocket();
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => subscribe((message) => {
    if (message.type === "os-view:changed") setReloadKey((key) => key + 1);
  }), [subscribe]);
  const gatewayUrl = getGatewayUrl();
  const client = useMemo(
    () => createDesktopExtrasClient(createFetchDesktopExtrasTransport(gatewayUrl)),
    [gatewayUrl],
  );
  return useDesktopExtras(client, reloadKey);
}
