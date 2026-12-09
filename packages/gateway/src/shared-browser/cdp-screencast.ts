import type { ScreencastFrame } from "../browser-runs/view-relay.js";

/** About 2 frames a second reach viewers; Chrome is acked for every frame so it keeps sending. */
const MIN_FRAME_INTERVAL_MS = 500;
/** Base64 of a ~2 MB JPEG; anything larger is dropped. */
const MAX_FRAME_BASE64 = 2_800_000;

type Request = (method: string, params: Record<string, unknown>, sessionId?: string) => Promise<unknown>;
interface CdpEventLike { method: string; params: Record<string, unknown>; sessionId?: string }

const finite = (value: unknown, min: number, max: number): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;

/**
 * One `Page.startScreencast` on the agent's page session at a time (spec 2787 browser-use live view). The CDP
 * driver feeds it every event through `handle`, which returns true for the frames it consumed.
 */
export function createCdpScreencast(options: { request: Request; now?: () => number; report?: (error: unknown) => void }) {
  const now = options.now ?? Date.now;
  const report = options.report ?? ((error: unknown) => console.warn("[browser-view] screencast", error instanceof Error ? error.name : "UnknownError"));
  let active: { sessionId: string; onFrame: (frame: ScreencastFrame) => void; lastAt: number } | null = null;

  return {
    start(sessionId: string, onFrame: (frame: ScreencastFrame) => void): () => void {
      const current = { sessionId, onFrame, lastAt: -Infinity };
      active = current;
      options.request("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 1280, maxHeight: 1280, everyNthFrame: 2 }, sessionId).catch(report);
      return () => {
        if (active !== current) return;
        active = null;
        options.request("Page.stopScreencast", {}, sessionId).catch(report);
      };
    },
    handle(event: CdpEventLike): boolean {
      if (event.method !== "Page.screencastFrame" || !active || event.sessionId !== active.sessionId) return false;
      const params = event.params;
      if (typeof params.sessionId === "number") {
        options.request("Page.screencastFrameAck", { sessionId: params.sessionId }, active.sessionId).catch(report);
      }
      const metadata = (params.metadata ?? {}) as Record<string, unknown>;
      const cssWidth = finite(metadata.deviceWidth, 1, 10_000);
      const cssHeight = finite(metadata.deviceHeight, 1, 10_000);
      const scrollX = finite(metadata.scrollOffsetX, -1e7, 1e7) ?? 0;
      const scrollY = finite(metadata.scrollOffsetY, -1e7, 1e7) ?? 0;
      const data = params.data;
      if (typeof data !== "string" || data.length > MAX_FRAME_BASE64 || cssWidth === null || cssHeight === null) return true;
      const at = now();
      if (at - active.lastAt < MIN_FRAME_INTERVAL_MS) return true;
      active.lastAt = at;
      active.onFrame({ data: Buffer.from(data, "base64"), cssWidth: Math.round(cssWidth), cssHeight: Math.round(cssHeight), scrollX, scrollY, ts: at });
      return true;
    },
  };
}
