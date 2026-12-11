import { useEffect, useState } from "react";

/**
 * Opens Settings → Integrations to connect an account (spec 2788 MAIL-2, CAL-3).
 *
 * The host route is WS-9 D29 (5358f91347, `parseSettingsConnectLink` in
 * @matrix-os/contracts/settings-deep-link): Electron and Web open Settings ›
 * Connect Apps for `settings://integrations?connect=<google_calendar|gmail|google_drive|outlook>`.
 * On a host without it the card still names the place to go (`connectAppsHint`).
 */
export interface ConnectBridge {
  openApp?: (name: string, path: string) => void;
  integrations?: () => Promise<Array<{ service: string; status: string }>>;
  describeService?: (service: string) => Promise<unknown>;
}

/**
 * Whether this app may use `service` at all. The inventory hides services the app has no grant for,
 * so "not listed" alone cannot say "not connected". Hosts answer a refused describe differently
 * (an error body, or a rejection), so only a reply with actions counts as allowed.
 */
async function appMayUse(bridge: ConnectBridge, service: string): Promise<boolean> {
  if (!bridge.describeService) return true;
  try {
    const described = await bridge.describeService(service);
    return Array.isArray((described as { actions?: unknown } | null)?.actions);
  } catch (error: unknown) {
    console.warn("[office] service grant unknown", error instanceof Error ? error.name : "UnknownError");
    return false;
  }
}

/**
 * Whether the owner has `service` connected: "connected" (an active account),
 * "disconnected" (none, or a host without the integrations list, where Connect
 * still applies), or "unknown" while the list is loading or could not be read;
 * an unknown state claims neither. Read again when the window comes back, so a
 * connection made in Settings shows without a reload.
 */
export type ServiceConnection = "connected" | "disconnected" | "unknown";

export function useServiceConnection(bridge: ConnectBridge | undefined, service: string): ServiceConnection {
  const list = bridge?.integrations;
  const [state, setState] = useState<ServiceConnection>(list ? "unknown" : "disconnected");
  const [check, setCheck] = useState(0);
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const again = () => { if (typeof document === "undefined" || document.visibilityState !== "hidden") setCheck((value) => value + 1); };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => { window.removeEventListener("focus", again); document.removeEventListener("visibilitychange", again); };
  }, []);
  useEffect(() => {
    if (!list) { setState("disconnected"); return undefined; }
    let live = true;
    list.call(bridge).then(
      async (services) => {
        const active = Array.isArray(services) && services.some((entry) => entry?.service === service && entry.status === "active");
        // Connect is offered only when the app may use the service and none is connected; a service the
        // app has no grant for may well be connected, so nothing is claimed (Codex r9).
        const next = active ? "connected" : (bridge && await appMayUse(bridge, service)) ? "disconnected" : "unknown";
        if (live) setState(next);
      },
      (error: unknown) => {
        console.warn("[office] integrations unavailable", error instanceof Error ? error.name : "UnknownError");
        if (live) setState("unknown");
      },
    );
    return () => { live = false; };
  }, [bridge, list, service, check]);
  return state;
}

export const SETTINGS_INTEGRATIONS_LINK = (service: string) => `settings://integrations?connect=${encodeURIComponent(service)}`;

/**
 * The manual way to connect, always shown beside a Connect button, for hosts that
 * do not route the Settings link yet (before WS-9 D29 is on main).
 */
export function connectAppsHint(service: string): string {
  return `Or open Settings › Connect Apps and connect ${service}.`;
}

export function openIntegrationsSettings(bridge: ConnectBridge | undefined, service: string): boolean {
  if (!bridge?.openApp) return false;
  try {
    bridge.openApp("Settings", SETTINGS_INTEGRATIONS_LINK(service));
    return true;
  } catch (error: unknown) {
    console.warn("[office] Settings could not be opened", error instanceof Error ? error.name : "UnknownError");
    return false;
  }
}
