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
  // `localhost:5173/x` is a host and port, not a scheme; only `scheme://` or a known scheme is taken as written.
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || /^(javascript|data|file|about|mailto|blob|vbscript|chrome|view-source):/i.test(trimmed);
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

/**
 * C2 route frames on `/ws/browser/route` (spec 2787 "Routed egress"): one
 * binary WebSocket message per frame, `[type u8][streamId u32 BE][payload]`.
 * Control payloads are JSON; DATA payloads are raw bytes.
 */
export const ROUTE_FRAME = Object.freeze({
  AUTH: 1,
  AUTH_OK: 2,
  OPEN: 3,
  OPENED: 4,
  DATA: 5,
  END: 6,
  CLOSE: 7,
  PING: 8,
  PONG: 9,
});
export type RouteFrameType = (typeof ROUTE_FRAME)[keyof typeof ROUTE_FRAME];
export const ROUTE_FRAME_MAX_BYTES = 64 * 1024;
export const ROUTE_FRAME_HEADER_BYTES = 5;
export const ROUTE_STREAMS_PER_SESSION = 256;
export const ROUTE_NEW_STREAMS_PER_SECOND = 50;
export const ROUTE_AUTH_TIMEOUT_MS = 5_000;
export const ROUTE_TICKET_TTL_MS = 60_000;

export const RouteOpenSchema = z.object({
  host: z.string().min(1).max(253).regex(/^[A-Za-z0-9.:\-\[\]_]+$/),
  port: z.number().int().min(1).max(65_535),
}).strict();
export const RouteCloseSchema = z.object({
  code: z.enum(["denied", "unreachable", "timeout", "limit", "closed", "route_lost", "invalid"]),
}).strict();
export const RouteTicketResponseSchema = z.object({
  ticket: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
  expiresAt: z.string().datetime(),
}).strict();

export interface RouteFrame {
  type: RouteFrameType;
  streamId: number;
  payload: Uint8Array;
}

export function encodeRouteFrame(type: RouteFrameType, streamId: number, payload: Uint8Array | string = new Uint8Array()): Uint8Array<ArrayBuffer> {
  const body = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
  if (ROUTE_FRAME_HEADER_BYTES + body.byteLength > ROUTE_FRAME_MAX_BYTES) throw new RangeError("Route frame too large");
  const frame = new Uint8Array(ROUTE_FRAME_HEADER_BYTES + body.byteLength);
  frame[0] = type;
  new DataView(frame.buffer).setUint32(1, streamId >>> 0, false);
  frame.set(body, ROUTE_FRAME_HEADER_BYTES);
  return frame;
}

/** Null for anything malformed or oversized; the caller closes the socket. */
export function decodeRouteFrame(data: Uint8Array): RouteFrame | null {
  if (data.byteLength < ROUTE_FRAME_HEADER_BYTES || data.byteLength > ROUTE_FRAME_MAX_BYTES) return null;
  const type = data[0]!;
  if (!Object.values(ROUTE_FRAME).includes(type as RouteFrameType)) return null;
  const streamId = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(1, false);
  return { type: type as RouteFrameType, streamId, payload: data.subarray(ROUTE_FRAME_HEADER_BYTES) };
}

export function routeFrameJson(frame: RouteFrame): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(frame.payload));
  } catch (error: unknown) {
    if (error instanceof SyntaxError || error instanceof TypeError) return null;
    throw error;
  }
}

/**
 * C3 `file://` on the routing computer (spec 2787 B-14): the path the Files API
 * reads for a `file://` address, never a URL the page view loads. `file://~/x`
 * means the home's `x`; an absolute path goes to the gateway as written, and
 * the gateway refuses anything outside the home (`file:///etc/shadow`).
 */
export function fileBrowserPath(input: string): string | null {
  const trimmed = input.trim();
  if (!/^file:\/\//i.test(trimmed) || trimmed.length > BROWSER_URL_MAX) return null;
  let rest = trimmed.slice("file://".length);
  try {
    rest = decodeURIComponent(rest);
  } catch (error: unknown) {
    if (error instanceof URIError) return null;
    throw error;
  }
  if (rest.includes("\0")) return null;
  if (rest === "~" || rest.startsWith("~/")) return rest.slice(2).replace(/\/+$/, "");
  if (!rest.startsWith("/")) return null;
  return rest.length > 1 ? rest.replace(/\/+$/, "") : "/";
}

/** The `file://` address for a path `fileBrowserPath` produced (home-relative paths use `~/`). */
export function fileBrowserUrl(path: string): string {
  // Each segment is encoded, so a name such as `100%.txt` round-trips through `fileBrowserPath`.
  const encoded = path.split("/").map((segment) => encodeURIComponent(segment)).join("/");
  return path.startsWith("/") ? `file://${encoded}` : `file://~/${encoded}`;
}
