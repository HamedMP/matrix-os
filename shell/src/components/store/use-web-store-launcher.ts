"use client";

import { useMemo } from "react";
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
