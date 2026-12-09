import { useCallback, useEffect, useRef, useState } from "react";
import type { BrowserViewClientFrame } from "@matrix-os/contracts/browser-runs";

/** The slice of a browser WebSocket the hook uses; hosts return a real `WebSocket`. */
export interface BrowserViewSocket {
  binaryType: string;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  close(): void;
  /** Owner input frames (JSON); hosts drop them while the socket isn't open. */
  send?(data: string): void;
}

/** Host port: open `WS /ws/browser/runs/:runId/view?ticket=` with the host's own auth (query token). */
export type BrowserViewConnector = (runId: string, ticket: string) => BrowserViewSocket;

/**
 * The newest screen of a live agent browser run as an object URL (spec 2787 browser-use, V3), or null. It
 * mints a ticket with `browser.stream.open`, connects through the host, and releases each frame's URL when
 * the next one arrives or the tile goes away.
 */
export interface LiveViewOptions {
  runId: string;
  live: boolean;
  openStream: ((input: { runId: string }) => Promise<{ ticket: string }>) | undefined;
  connect: BrowserViewConnector | undefined;
}

/** Watch-only: the newest frame of a live run. */
export function useLiveFrame(options: LiveViewOptions): string | null {
  return useLiveView(options).frameUrl;
}

/** The newest frame plus `send` for owner input over the same socket (the gateway ignores it unless the owner has control). */
export function useLiveView(options: LiveViewOptions): { frameUrl: string | null; send: (frame: BrowserViewClientFrame) => void } {
  const { runId, live, openStream, connect } = options;
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const socketRef = useRef<BrowserViewSocket | null>(null);

  useEffect(() => {
    if (!live || !openStream || !connect) return undefined;
    let cancelled = false;
    let socket: BrowserViewSocket | null = null;
    let current: string | null = null;
    const show = (next: string | null) => {
      if (current) URL.revokeObjectURL(current);
      current = next;
      setFrameUrl(next);
    };
    openStream({ runId }).then(({ ticket }) => {
      if (cancelled) return;
      socket = connect(runId, ticket);
      socketRef.current = socket;
      socket.binaryType = "blob";
      socket.onmessage = (event) => {
        // JSON frames (meta, state, frame headers) are text; the JPEG that follows a header is binary.
        if (event.data instanceof Blob) show(URL.createObjectURL(event.data));
      };
      socket.onclose = () => { if (!cancelled) show(null); };
    }).catch((error: unknown) => {
      // No view (not the owner, run ended, live view off): the tile keeps its placeholder.
      console.warn("[browser-runs] live view unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => {
      cancelled = true;
      socketRef.current = null;
      if (socket) { socket.onmessage = null; socket.onclose = null; socket.close(); }
      if (current) URL.revokeObjectURL(current);
      current = null;
      setFrameUrl(null);
    };
  }, [runId, live, openStream, connect]);

  const send = useCallback((frame: BrowserViewClientFrame) => { socketRef.current?.send?.(JSON.stringify(frame)); }, []);
  return { frameUrl, send };
}
