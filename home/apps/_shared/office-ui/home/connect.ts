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
