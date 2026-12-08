import { z } from "zod/v4";

/**
 * D29 (Studio v2 interfaces): the only Settings deep link an app may open is
 * `settings://integrations?connect=<service>`, with the service from a closed
 * list. Every other `settings://` path is refused: no free-form sections, no
 * extra parameters. Both `openApp` routers (Electron and the Web app bridge)
 * use this parser, and open Settings at the integrations section with the
 * service preselected (WS-15 owns the section).
 */
export const SETTINGS_DEEP_LINK_PREFIX = "settings://";
export const SettingsConnectServiceSchema = z.enum(["google_calendar", "gmail", "google_drive", "outlook"]);
export type SettingsConnectService = z.infer<typeof SettingsConnectServiceSchema>;

export interface SettingsConnectLink {
  section: "integrations";
  connect: SettingsConnectService;
}

const EXACT = /^settings:\/\/integrations\?connect=([a-z_]{1,32})$/;

/** The link's target, or null for anything that isn't exactly an allowed Connect Apps link. */
export function parseSettingsConnectLink(value: string): SettingsConnectLink | null {
  const match = EXACT.exec(value);
  if (!match) return null;
  const service = SettingsConnectServiceSchema.safeParse(match[1]);
  return service.success ? { section: "integrations", connect: service.data } : null;
}

export function isSettingsDeepLink(value: string): boolean {
  return value.startsWith(SETTINGS_DEEP_LINK_PREFIX);
}
