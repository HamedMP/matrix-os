import "@matrix-os/ui/store.css";
import { useMemo } from "react";
import { StoreView, storeViewFromParams } from "@matrix-os/ui/store";
import { LayoutGrid } from "@renderer/lib/hugeicons";
import { EmptyState } from "../../design/primitives";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { createElectronStorePort } from "./electron-store-port";

const APP_PATH = /^apps\/([a-z0-9][a-z0-9_-]{0,63})(?:\/|$)/;

/** `__matrix-store__` as an Electron Desktop tab (spec 2786 R-UI-1). */
export default function ElectronStoreHost({ tabRef }: { tabRef?: { kind: string; params?: Readonly<Record<string, string>> } }) {
  const api = useConnection(state => state.api);
  const runtimeSlot = useConnection(state => state.runtimeSlot);
  const platformHost = useConnection(state => state.platformHost);
  const port = useMemo(() => api ? createElectronStorePort(api, runtimeSlot, platformHost, (path, name) => {
    const slug = APP_PATH.exec(path)?.[1];
    if (slug) useTabs.getState().openTab({ kind: "app", slug, title: name });
  }) : null, [api, runtimeSlot, platformHost]);
  if (!port) return <EmptyState icon={<LayoutGrid size={28} />} headline="Matrix Store" description="Connect to a Matrix computer to browse and install apps." />;
  const view = storeViewFromParams(tabRef?.kind === "builtin" ? tabRef.params : undefined);
  return <StoreView key={view} port={port} initialView={view} />;
}
