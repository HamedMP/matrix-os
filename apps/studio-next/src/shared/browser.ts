import { z } from "zod/v4";

/** IPC for Browser tabs rendered as `<webview>` (Figma 37.1, 20.3/84.x browser use). */
export const BROWSER_CHANNELS = {
  partition: "studio:browser-partition",
  networkLog: "studio:browser-network-log",
  devtools: "studio:browser-devtools",
  routeState: "studio:browser-route-state",
} as const;

/** This Mac's own browser partition (not routed). */
export const LOCAL_BROWSER_PARTITION = "persist:browser";

export const BrowserComputerSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
export const BrowserPartitionRequestSchema = z.strictObject({ computer: BrowserComputerSchema.nullable() });
export const BrowserPartitionResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), partition: z.string().max(128) }),
  z.strictObject({ ok: z.literal(false), message: z.string().max(200) }),
]);
export const BrowserNetworkLogRequestSchema = z.strictObject({ computer: BrowserComputerSchema });
export const BrowserNetworkEntrySchema = z.strictObject({
  at: z.number(), method: z.string().max(16), url: z.string().max(2048), status: z.number().int().nullable(),
  error: z.string().max(128).optional(), resourceType: z.string().max(32).optional(), via: z.string().max(64),
});
export const BrowserNetworkLogResponseSchema = z.array(BrowserNetworkEntrySchema).max(500);
export const BrowserDevtoolsRequestSchema = z.strictObject({
  webContentsId: z.number().int().positive().max(2 ** 31),
  mode: z.enum(["bottom", "right", "detach"]).optional(),
});
export const BrowserRouteStateSchema = z.strictObject({
  computer: BrowserComputerSchema,
  state: z.enum(["idle", "connecting", "routed", "route_lost"]),
});
