import { z } from "zod/v4";

/**
 * Studio v2 WS-9 Browser contract (spec 2787 B-1–B-6, "Zod modules"). C1 ships
 * the tab schema; the route frames for routed tabs arrive with C2.
 */

export const BROWSER_TABS_MAX = 50;
export const BROWSER_URL_MAX = 2048;

export const BrowserTabModeSchema = z.enum(["routed", "streamed", "this_mac"]);
export const BrowserRouteStateSchema = z.enum(["connecting", "routed", "route_lost", "computer_offline", "login_wall"]);

export const BrowserTabIdSchema = z.string().regex(/^bt_[0-9a-f]{16,32}$/);

export const BrowserTabSchema = z.object({
  tabId: BrowserTabIdSchema,
  /** WS-3 `StudioComputerIdSchema` form. */
  computerId: z.string().min(1).max(80),
  mode: BrowserTabModeSchema,
  /** Empty for a new tab. */
  url: z.string().max(BROWSER_URL_MAX),
  title: z.string().max(256).optional(),
  routeState: BrowserRouteStateSchema.optional(),
}).strict();

export const BrowserTabsStateSchema = z.object({
  version: z.literal(1),
  tabs: z.array(BrowserTabSchema).max(BROWSER_TABS_MAX),
  activeTabId: BrowserTabIdSchema.nullable(),
  /** The computer a new tab opens on (B-4: the last used). */
  lastComputerId: z.string().min(1).max(80).nullable(),
}).strict();

export type BrowserTabMode = z.infer<typeof BrowserTabModeSchema>;
export type BrowserRouteState = z.infer<typeof BrowserRouteStateSchema>;
export type BrowserTab = z.infer<typeof BrowserTabSchema>;
export type BrowserTabsState = z.infer<typeof BrowserTabsStateSchema>;

/** Only http(s) pages, with a scheme added to a bare host (`example.com` → `https://example.com`). */
export function normalizeBrowserUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > BROWSER_URL_MAX) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}
