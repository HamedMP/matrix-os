import type { MatrixClient } from "@matrix-os/client";
import type { BrowserViewClientFrame } from "@matrix-os/contracts/browser-runs";
import { useCallback, useEffect, useRef, useState } from "react";
import { currentBearer, useClient } from "@/platform/client";
import { isGatewayPath, joinGatewayPath } from "@/platform/gateway-path";
import { fixtureActive } from "@/platform/launch";
import { runsClient, type RunRef } from "./data";
import { errorCode } from "./model";

/**
 * The live view of an agent's browser window (spec 2787 browser-use V3): mint the 60 s single-use
 * ticket with `browser.stream.open`, open `WS /ws/browser/runs/:runId/view` on the run's computer,
 * and show the newest JPEG frame. Owner input (tap, scroll, text, keys) goes back over the same socket
 * and the gateway only accepts it while the owner has control.
 */

const bases = new Map<string, Promise<string>>();

/** A computer's gateway base path relative to this origin ("" for the primary). */
export function computerBase(client: MatrixClient, slot: string): Promise<string> {
  if (slot === "primary") return Promise.resolve("");
  let base = bases.get(slot);
  if (!base) {
    base = client.computers.get(slot).then((item) => {
      const path = (item as { gatewayPath?: string | null }).gatewayPath ?? "";
      if (!path || !isGatewayPath(path)) throw new Error("computer has no gateway path");
      return path;
    });
    base.catch(() => bases.delete(slot));
    if (bases.size >= 32) bases.delete(bases.keys().next().value!);
    bases.set(slot, base);
  }
  return base;
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** `ws(s)://<origin><base>/ws/browser/runs/<id>/view?ticket=&token=` (browsers can't set headers on upgrades). */
export function viewSocketUrl(origin: string, base: string, runId: string, ticket: string, token: string): string {
  if (!RUN_ID.test(runId)) throw new Error("invalid run id");
  const path = `/ws/browser/runs/${encodeURIComponent(runId)}/view`;
  const url = new URL(base ? joinGatewayPath(base, path) : path, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("ticket", ticket);
  url.searchParams.set("token", token);
  return url.toString();
}

export type LiveState = "off" | "connecting" | "live" | "unavailable";

export function useLiveView(ref: RunRef | null, live: boolean): { frameUrl: string | null; state: LiveState; send(frame: BrowserViewClientFrame): void } {
  const client = useClient();
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [state, setState] = useState<LiveState>("off");
  const socketRef = useRef<WebSocket | null>(null);
  const slot = ref?.slot ?? null;
  const runId = ref?.run.runId ?? null;

  useEffect(() => {
    if (!live || !slot || !runId || fixtureActive("figma")) return undefined;
    let cancelled = false;
    let socket: WebSocket | null = null;
    let current: string | null = null;
    const show = (next: string | null) => {
      if (current) URL.revokeObjectURL(current);
      current = next;
      setFrameUrl(next);
    };
    setState("connecting");
    void (async () => {
      try {
        const open = runsClient(client, slot).openStream;
        if (!open) throw new Error("no live view");
        const [{ ticket }, base, token] = await Promise.all([open({ runId }, { signal: AbortSignal.timeout(8_000) }), computerBase(client, slot), currentBearer()]);
        if (cancelled) return;
        socket = new WebSocket(viewSocketUrl(location.href, base, runId, ticket, token));
        socketRef.current = socket;
        socket.binaryType = "blob";
        socket.addEventListener("message", (event: MessageEvent) => {
          // Text frames are meta/state/frame headers; the JPEG after a header is binary.
          if (event.data instanceof Blob) { show(URL.createObjectURL(event.data)); setState("live"); }
        });
        socket.addEventListener("close", () => { if (!cancelled) { show(null); setState("unavailable"); } });
      } catch (error: unknown) {
        // No live view (no browser runtime on that computer, run ended, not the owner's session): keep the placeholder.
        console.warn("[browser-use] live view unavailable", errorCode(error));
        if (!cancelled) setState("unavailable");
      }
    })();
    return () => {
      cancelled = true;
      socketRef.current = null;
      socket?.close();
      if (current) URL.revokeObjectURL(current);
      current = null;
      setFrameUrl(null);
      setState("off");
    };
  }, [client, live, slot, runId]);

  const send = useCallback((frame: BrowserViewClientFrame) => {
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
  }, []);
  return { frameUrl, state, send };
}
