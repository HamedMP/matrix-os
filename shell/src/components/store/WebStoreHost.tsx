"use client";

import { useMemo } from "react";
import { StoreView } from "@matrix-os/ui/store";
import { useWindowManager } from "@/hooks/useWindowManager";
import { routeAppBridgeLaunch } from "@/lib/builtin-apps";
import { createWebStorePort } from "./web-store-port";

/** `__matrix-store__` on Web Desktop and Web Canvas (spec 2786 R-UI-1). */
export function WebStoreHost() {
  const port = useMemo(() => createWebStorePort((path, name) => {
    routeAppBridgeLaunch(name, path, (title, target) => useWindowManager.getState().openWindow(title, target, 0));
  }), []);
  return <StoreView port={port} />;
}
