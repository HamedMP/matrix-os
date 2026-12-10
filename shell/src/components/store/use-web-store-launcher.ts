"use client";

import { useEffect, useMemo } from "react";
import { useCommandStore } from "@/stores/commands";
import { STORE_COMMANDS, storeListingPath, useStoreEnabled } from "@matrix-os/ui/store";
import { STORE_LINK_COOKIE, STORE_LINK_PARAM, storeLinkListingId } from "@matrix-os/contracts/store";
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

/** Reads a share link's listing id off this page and removes it (the query parameter and the cookie), so it opens once. */
function takeStoreLink(): string | null {
  const id = storeLinkListingId(window.location.search, document.cookie);
  const url = new URL(window.location.href);
  if (url.searchParams.has(STORE_LINK_PARAM)) {
    url.searchParams.delete(STORE_LINK_PARAM);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }
  if (document.cookie.includes(`${STORE_LINK_COOKIE}=`)) document.cookie = `${STORE_LINK_COOKIE}=; Max-Age=0; Path=/`;
  return id;
}

/**
 * A Store share link on Web Desktop and Web Canvas: the platform checked the listing and sent the
 * browser here with its id (STORE_LINK_PARAM, STORE_LINK_COOKIE). Once the Store flag is on, the
 * Store opens on that listing's detail. While the flag is off the link is left in place.
 */
export function useWebStoreLink(enabled: boolean, open: (path: string, name?: string) => void): void {
  // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent -- not derived state: the share link lives in the address bar and a cookie (an external system), is consumed once, and opens a window through the shell's launcher.
  useEffect(() => {
    if (!enabled) return;
    const id = takeStoreLink();
    if (id) open(storeListingPath(id), "Matrix Store");
  }, [enabled, open]);
}
