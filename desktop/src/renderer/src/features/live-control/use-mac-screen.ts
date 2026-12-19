import type { LiveControlClientScreen, LiveControlTarget } from "@matrix-os/ui/live-control";
import { useEffect, useState } from "react";
import type { LiveControlMacApp } from "../../../../shared/live-control-ipc";
import { invoke } from "../../lib/operator";

export const MATRIX_BROWSER_TARGET = "matrix_browser";
const report = (context: string, error: unknown) => console.warn(`[live-control] ${context}`, error instanceof Error ? error.name : "UnknownError");

/** The screen port for one Mac app the owner picked. Every read and command goes through the trusted core. */
export function createMacScreen(app: LiveControlMacApp): LiveControlClientScreen {
  return {
    label: app.name,
    observe: () => invoke("live-control:mac-observe", { appId: app.id }),
    execute: (input) => invoke("live-control:mac-execute", { appId: app.id, ...input }),
  };
}

/**
 * What Live Control can drive from this Mac, and which the owner chose. The
 * choice is the Matrix Browser until they pick an app; nothing here is saved,
 * because process ids do not outlive the app.
 */
export function useMacScreen() {
  const [supported, setSupported] = useState(false);
  const [permitted, setPermitted] = useState(false);
  const [apps, setApps] = useState<LiveControlMacApp[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [askPermission, setAskPermission] = useState(false);

  /** Re-reads what this Mac offers. Returns whether apps can be driven now. */
  async function refresh(): Promise<boolean> {
    try {
      const status = await invoke("live-control:mac-status", {});
      setSupported(status.supported);
      setPermitted(status.accessibility);
      if (!status.supported) return false;
      const list = (await invoke("live-control:mac-apps", {})).apps;
      setApps(list);
      // An app that quit cannot stay chosen, and neither can one this Mac no longer lets Matrix drive.
      setSelectedId((current) => (status.accessibility && current !== null && list.some((app) => app.id === current) ? current : null));
      if (status.accessibility) setAskPermission(false);
      return status.accessibility;
    } catch (error: unknown) { report("mac screen unavailable", error); return false; }
  }
  useEffect(() => {
    let active = true;
    invoke("live-control:mac-status", {}).then((status) => {
      if (!active) return;
      setSupported(status.supported);
      setPermitted(status.accessibility);
    }).catch((error: unknown) => report("mac status unavailable", error));
    return () => { active = false; };
  }, []);

  const selected = apps.find((app) => app.id === selectedId) ?? null;
  const targets: LiveControlTarget[] = [
    { value: MATRIX_BROWSER_TARGET, label: "Matrix Browser" },
    ...apps.map((app) => ({ value: `app:${app.id}`, label: `${app.name} on this Mac` })),
  ];
  return {
    supported,
    targets,
    value: selected ? `app:${selected.id}` : MATRIX_BROWSER_TARGET,
    /** Set only when the chosen app can be driven now. */
    screen: selected && permitted ? createMacScreen(selected) : undefined,
    /** The owner picked an app before allowing Matrix to drive this Mac. The choice stays the Matrix Browser until they do. */
    needsPermission: askPermission,
    refresh,
    select(value: string) {
      const id = value.startsWith("app:") ? Number(value.slice(4)) : NaN;
      if (!Number.isSafeInteger(id)) { setSelectedId(null); setAskPermission(false); return; }
      void refresh().then((allowed) => {
        setSelectedId(allowed ? id : null);
        setAskPermission(!allowed);
      });
    },
    openSettings() {
      invoke("live-control:mac-open-settings", {}).catch((error: unknown) => report("could not open settings", error));
    },
  };
}
