"use client";

/**
 * Loads what the host needs around the open view: the owner's space through
 * `/api/blackboard/space`, and the open view's data through
 * `views/:id/data`, kept current by live `source.changed` frames over
 * `/ws/blackboard`. The view itself is held by the view document
 * (`document.ts`). Every request has a timeout; failures surface as one
 * generic message, never the server's words.
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { BlackboardView, Space } from "@matrix-os/contracts/blackboard";
import { logFailure } from "../compose/messages";
import type { BlackboardSocket } from "../compose/socket";
import type { SourceResults } from "./Renderer";

const TIMEOUT_MS = 10_000;
/** Widest a view is drawn (design: Home, 1240 on a 1440 board). */
const VIEW_MAX_WIDTH = 1240;

export const spaceKey = (gatewayUrl: string) => ["blackboard", "space", gatewayUrl] as const;

async function getJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    ...init,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { "content-type": "application/json", ...init.headers },
  });
  if (!response.ok) throw new Error(`Blackboard request failed (${response.status})`);
  return (await response.json()) as T;
}

export interface SpaceState {
  space: Space | null;
  /** True once the space has answered. */
  loaded: boolean;
  failed: boolean;
}

export function useSpace(gatewayUrl: string): SpaceState {
  const space = useQuery({
    queryKey: spaceKey(gatewayUrl),
    queryFn: () => getJson<{ space: Space }>(`${gatewayUrl}/api/blackboard/space`).then(
      (body) => body.space,
      (error: unknown) => {
        logFailure("space load", error);
        throw error;
      },
    ),
  });
  return { space: space.data ?? null, loaded: space.isSuccess, failed: space.isError };
}

interface LiveResults {
  viewId: string | null;
  results: SourceResults;
}

/**
 * The view's source results: fetched once per view and set of sources (owner
 * edits and drafts do not refetch), with live updates on top. Live results
 * are bounded by the view's sources and dropped when the view changes.
 */
export function useViewData(gatewayUrl: string, view: BlackboardView | null, socket: BlackboardSocket): { results: SourceResults | null; failed: boolean } {
  const viewId = view?.id ?? null;
  const names = view ? Object.keys(view.sources ?? {}).sort() : [];
  const key = names.join(",");
  const data = useQuery({
    queryKey: ["blackboard", "data", gatewayUrl, viewId, key],
    queryFn: () => getJson<SourceResults>(`${gatewayUrl}/api/blackboard/views/${encodeURIComponent(viewId!)}/data`, {
      method: "POST",
      body: JSON.stringify({ sources: key.split(",") }),
    }).catch((error: unknown) => {
      logFailure("data load", error);
      throw error;
    }),
    enabled: viewId !== null && key.length > 0,
    // Keep the figures while a changed set of sources loads, but never another view's.
    placeholderData: (previous, query) => (query?.queryKey[3] === viewId ? previous : undefined),
  });
  const [live, setLive] = useState<LiveResults>({ viewId: null, results: {} });

  useEffect(() => {
    if (!viewId) return undefined;
    const release = socket.follow(viewId);
    const unlisten = socket.listen((event) => {
      if (event.kind !== "frame" || event.frame.type !== "source.changed" || event.frame.viewId !== viewId) return;
      const { source, result } = event.frame;
      setLive((previous) => ({ viewId, results: { ...(previous.viewId === viewId ? previous.results : {}), [source]: result } }));
    });
    return () => {
      unlisten();
      release();
    };
  }, [socket, viewId]);

  const fetched = key.length === 0 ? {} : data.data ?? null;
  const results = fetched && live.viewId === viewId ? { ...fetched, ...live.results } : fetched;
  return { results, failed: data.isError };
}

/** The width views are laid out at: the window less the board's side padding, at most 1240. */
export function useBoardWidth(): number {
  const [width, setWidth] = useState(1024);
  useEffect(() => {
    // 16px a side on phones, 24px above 640px (see .bb-view).
    const measure = () => setWidth(Math.min(window.innerWidth - (window.innerWidth <= 640 ? 32 : 48), VIEW_MAX_WIDTH));
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  return width;
}
