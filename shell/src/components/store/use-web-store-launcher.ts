"use client";

import { useEffect, useMemo } from "react";
import { useCommandStore } from "@/stores/commands";
import { useStoreEnabled } from "@matrix-os/ui/store";
import type { AppEntry } from "@/hooks/useWindowManager";
import { gatewayAssetUrl } from "@/lib/gateway";
import { createWebStorePort } from "./web-store-port";

export const MATRIX_STORE_PATH = "__matrix-store__";

/** Adds "Matrix Store" to the launcher only while `studio_v2 && studio_v2_store` is on (R-UI-1). */
export function withMatrixStoreEntry(apps: AppEntry[], enabled: boolean): AppEntry[] {
  if (!enabled || apps.some(app => app.path === MATRIX_STORE_PATH)) return apps;
  return [...apps, { name: "Matrix Store", path: MATRIX_STORE_PATH, iconUrl: gatewayAssetUrl("/icons/v3-app-gallery.png") }];
}

export function useWebStoreEnabled(): boolean {
  const port = useMemo(() => createWebStorePort(() => undefined), []);
  return useStoreEnabled(port);
}

const STORE_COMMAND_ID = "action:open-matrix-store";

/** R-UI-3 on Web Desktop and Web Canvas: "Open Matrix Store" in ⌘K while the Store flag is on. */
export function useWebStoreCommands(enabled: boolean, open: (path: string, name?: string) => void): void {
  const register = useCommandStore(s => s.register);
  const unregister = useCommandStore(s => s.unregister);
  useEffect(() => {
    if (!enabled) return;
    register([{
      id: STORE_COMMAND_ID,
      label: "Open Matrix Store",
      group: "Actions",
      keywords: ["store", "matrix store", "apps", "install", "gallery", "browse", "get apps"],
      execute: () => open(MATRIX_STORE_PATH, "Matrix Store"),
    }]);
    return () => unregister([STORE_COMMAND_ID]);
  }, [enabled, open, register, unregister]);
}
