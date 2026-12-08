"use client";

import { useMemo } from "react";
import { StoreView, storeListingFromParams, storeListingFromPath, storeViewFromParams, storeViewFromPath } from "@matrix-os/ui/store";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useSocket } from "@/hooks/useSocket";
import { routeAppBridgeLaunch } from "@/lib/builtin-apps";
import { createWebStorePort, openWebSystemUpdate } from "./web-store-port";

/**
 * `__matrix-store__` on Web Desktop and Web Canvas (spec 2786 R-UI-1), and the Store tab in Web
 * Studio, which passes its tab ref (the view rides in the tab's params) instead of a window path.
 */
export function WebStoreHost({ path, tabRef }: { path?: string; tabRef?: { kind: string; params?: Readonly<Record<string, string>> } }) {
  const { send } = useSocket();
  const port = useMemo(() => createWebStorePort((path, name) => {
    routeAppBridgeLaunch(name, path, (title, target) => useWindowManager.getState().openWindow(title, target, 0));
  }, prompt => {
    // R-BR-9: the same build request the gallery sends, into a new Chat on this computer.
    send({ type: "message", text: prompt });
    useWindowManager.getState().openWindow("Chat", "__chat__", 0);
  },
  // R-ER-4: this window's computer is the page's own, so its update lives in the shell's Settings.
  { updateSystem: openWebSystemUpdate }), [send]);
  const params = tabRef?.kind === "builtin" ? tabRef.params : undefined;
  const view = path !== undefined ? storeViewFromPath(path) : storeViewFromParams(params);
  // A share link opens the Store on one listing (`__matrix-store__:listing:<id>`, or `{ listing }` in a tab).
  const listing = path !== undefined ? storeListingFromPath(path) : storeListingFromParams(params);
  return <StoreView key={`${view}:${listing ?? ""}`} port={port} initialView={view} initialListingId={listing} />;
}
