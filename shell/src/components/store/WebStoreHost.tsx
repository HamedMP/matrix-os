"use client";

import { useMemo } from "react";
import { StoreView, storeViewFromPath } from "@matrix-os/ui/store";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useSocket } from "@/hooks/useSocket";
import { routeAppBridgeLaunch } from "@/lib/builtin-apps";
import { createWebStorePort } from "./web-store-port";

/** `__matrix-store__` on Web Desktop and Web Canvas (spec 2786 R-UI-1). */
export function WebStoreHost({ path }: { path?: string }) {
  const { send } = useSocket();
  const port = useMemo(() => createWebStorePort((path, name) => {
    routeAppBridgeLaunch(name, path, (title, target) => useWindowManager.getState().openWindow(title, target, 0));
  }, prompt => {
    // R-BR-9: the same build request the gallery sends, into a new Chat on this computer.
    send({ type: "message", text: prompt });
    useWindowManager.getState().openWindow("Chat", "__chat__", 0);
  }), [send]);
  return <StoreView key={path} port={port} initialView={storeViewFromPath(path)} />;
}
