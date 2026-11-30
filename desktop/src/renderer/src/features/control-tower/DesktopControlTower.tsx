import { useMemo, useState } from "react";
import type { FactoryEmployee } from "@matrix-os/contracts/factory/client";
import {
  ControlTower, controlTowerSelectionKey, createHttpControlTowerClient, createPlatformProvisioner,
  type ControlTowerClient, type SelectionStorage,
} from "@matrix-os/ui/control-tower";
import type { ApiClient } from "../../lib/api";
import { invoke } from "../../lib/operator";
import { useConnection } from "../../stores/connection";
import { openChatIndex } from "../mission-control/navigation-roots";

const SELECTION_KEY = controlTowerSelectionKey("desktop");

function rendererStorage(): SelectionStorage | undefined {
  try {
    return window.localStorage;
  } catch (error: unknown) {
    console.warn("[control-tower] selection storage unavailable:", error instanceof Error ? error.name : typeof error);
    return undefined;
  }
}

function openExternal(url: string): void {
  if (!/^https:\/\//.test(url)) return;
  void invoke("shell:open-external", { url }).catch((error: unknown) => {
    console.warn("[control-tower] external open failed:", error instanceof Error ? error.name : typeof error);
  });
}

/**
 * Electron Desktop's Control Tower client. The coordinator lives on the main
 * computer, so requests are bound to the primary slot whichever computer is
 * selected. Hires post to the platform with the device credential the trusted
 * core injects for the platform host; the renderer never sees it.
 */
export function createDesktopControlTowerClient(api: ApiClient): ControlTowerClient {
  const primary = api.forRuntime("primary");
  const fetchPrimary: typeof fetch = (input, init) => primary.fetchGateway(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init,
  );
  return createHttpControlTowerClient({
    gatewayUrl: api.baseUrl,
    fetch: fetchPrimary,
    provisioner: createPlatformProvisioner({ origin: api.baseUrl, fetch: fetchPrimary }),
  });
}

/** Electron Desktop adapter for the shared Control Tower. */
export function DesktopControlTower({ active = true, onOpenComputer }: {
  active?: boolean;
  /** Switches to an employee's computer; omitted, Open computer is disabled. */
  onOpenComputer?: (employee: FactoryEmployee) => void;
}) {
  const api = useConnection((state) => state.api);
  const client = useMemo(() => api ? createDesktopControlTowerClient(api) : null, [api]);
  const [storage] = useState(() => rendererStorage());
  if (!client) {
    return <p role="alert" className="px-6 py-16 text-center text-[13px]" style={{ color: "var(--text-secondary)" }}>
      Sign in to your Matrix computer to open Control Tower.
    </p>;
  }
  return <div className="flex h-full min-h-0 flex-col overflow-hidden" data-slot="desktop-control-tower">
    <ControlTower client={client} storage={storage} selectionKey={SELECTION_KEY} active={active}
      onOpenChat={() => { openChatIndex(); }} onOpenComputer={onOpenComputer} onOpenUrl={openExternal} />
  </div>;
}
