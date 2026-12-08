/**
 * Opens Settings → Integrations to connect an account (spec 2788 MAIL-2, CAL-3).
 *
 * swarm-stub: the WS-15 deep link `settings://integrations?connect=<service>`.
 * Until it lands this asks the host to open Settings through `openApp`; a host
 * that refuses leaves the owner on the card, which names the place to go.
 */
export interface ConnectBridge {
  openApp?: (name: string, path: string) => void;
}

export const SETTINGS_INTEGRATIONS_LINK = (service: string) => `settings://integrations?connect=${encodeURIComponent(service)}`;

/**
 * The manual way to connect, always shown beside a Connect button: no host routes
 * the Settings link from an app yet (requested from WS-15), so the button may do nothing.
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
