"use client";

import { useEffect, useMemo } from "react";
import { useCommandStore } from "@/stores/commands";
import { STORE_COMMANDS, useStoreEnabled } from "@matrix-os/ui/store";
import type { AppEntry } from "@/hooks/useWindowManager";
import { gatewayAssetUrl } from "@/lib/gateway";
import { createWebStorePort } from "./web-store-port";

export const MATRIX_STORE_PATH = "__matrix-store__";

const LEGACY_GALLERY = /(^|\/)apps\/app-gallery(\/|$)/;

/**
 * Adds "Matrix Store" to the launcher only while `studio_v2 && studio_v2_store` is on (R-UI-1), and
 * then hides the legacy App Gallery app: one name for one place to get apps (copy pass P1).
 */
export function withMatrixStoreEntry(apps: AppEntry[], enabled: boolean): AppEntry[] {
  if (!enabled) return apps;
  const visible = apps.filter(app => !LEGACY_GALLERY.test(app.path) && !("slug" in app && app.slug === "app-gallery"));
  if (visible.some(app => app.path === MATRIX_STORE_PATH)) return visible;
  return [...visible, { name: "Matrix Store", path: MATRIX_STORE_PATH, iconUrl: gatewayAssetUrl("/icons/v3-app-gallery.png") }];
}

export function useWebStoreEnabled(): boolean {
  const port = useMemo(() => createWebStorePort(() => undefined), []);
  return useStoreEnabled(port);
}

const STORE_COMMAND_IDS = STORE_COMMANDS.map(c => `action:${c.id === "store-open" ? "open-matrix-store" : c.id}`);

/** R-UI-3 on Web Desktop and Web Canvas: "Open Matrix Store" in ⌘K while the Store flag is on. */
export function useWebStoreCommands(enabled: boolean, open: (path: string, name?: string) => void): void {
  const register = useCommandStore(s => s.register);
  const unregister = useCommandStore(s => s.unregister);
  useEffect(() => {
    if (!enabled) return;
    register(STORE_COMMANDS.map((command, i) => ({
      id: STORE_COMMAND_IDS[i]!,
      label: command.title,
      group: "Actions",
      keywords: [...command.keywords, "matrix store"],
      execute: () => open(command.view === "discover" ? MATRIX_STORE_PATH : `${MATRIX_STORE_PATH}:${command.view}`, "Matrix Store"),
    })));
    return () => unregister(STORE_COMMAND_IDS);
  }, [enabled, open, register, unregister]);
}
