import { z } from "zod/v4";

/**
 * Figma 17.3 Ports (`3084:33702`): dev servers listening on a computer, for the status bar's "2 ports" and the
 * right-panel Browser preview (3b.15). Same shape as WS-3's `StudioPort` and WS-9's `PreviewPort`.
 */
export const STUDIO_PORTS_MAX = 32;
/** Ports below this are system services, never a dev server. */
export const STUDIO_PORTS_MIN_PORT = 1024;

export const StudioPortSchema = z.strictObject({
  port: z.number().int().min(STUDIO_PORTS_MIN_PORT).max(65_535),
  /** The listening process, e.g. "vite", "next", "node". */
  label: z.string().min(1).max(40),
  url: z.string().max(64).regex(/^http:\/\/localhost:\d{4,5}$/),
});
export type StudioPort = z.infer<typeof StudioPortSchema>;

export const StudioPortsResponseSchema = z.strictObject({
  ports: z.array(StudioPortSchema).max(STUDIO_PORTS_MAX),
  observedAt: z.string().datetime(),
});
export type StudioPortsResponse = z.infer<typeof StudioPortsResponseSchema>;
