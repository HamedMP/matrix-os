"use client";

/**
 * Loads the owner's board for the host: the space, its home view and that
 * view's data, through `/api/blackboard/space`, `views/:id` and
 * `views/:id/data`. Live updates over `/ws/blackboard` arrive with the
 * renderer (C3). Every request has a timeout; failures surface as one generic
 * message, never the server's words.
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { BlackboardView, Space } from "@matrix-os/contracts/blackboard";
import type { SourceResults } from "./BoardView";

const TIMEOUT_MS = 10_000;
/** Widest a view is drawn (design: Home, 1240 on a 1440 board). */
const VIEW_MAX_WIDTH = 1240;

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

interface Board {
  space: Space;
  view: BlackboardView | null;
}

async function loadBoard(gatewayUrl: string): Promise<Board> {
  const { space } = await getJson<{ space: Space }>(`${gatewayUrl}/api/blackboard/space`);
  if (!space.home) return { space, view: null };
  const { view } = await getJson<{ view: BlackboardView }>(`${gatewayUrl}/api/blackboard/views/${encodeURIComponent(space.home)}`);
  return { space, view };
}

async function loadData(gatewayUrl: string, view: BlackboardView): Promise<SourceResults> {
  const sources = Object.keys(view.sources ?? {});
  if (sources.length === 0) return {};
  return getJson<SourceResults>(`${gatewayUrl}/api/blackboard/views/${encodeURIComponent(view.id)}/data`, {
    method: "POST",
    body: JSON.stringify({ sources }),
  });
}

function logFailure(what: string, error: unknown): void {
  console.warn(`[blackboard] ${what} failed:`, error instanceof Error ? error.name : "unknown");
}

export interface BoardState {
  space: Space | null;
  view: BlackboardView | null;
  results: SourceResults | null;
  /** True once the space has answered (with or without a home view). */
  loaded: boolean;
  failed: boolean;
}

export function useBoard(gatewayUrl: string): BoardState {
  const board = useQuery({
    queryKey: ["blackboard", "board", gatewayUrl],
    queryFn: () => loadBoard(gatewayUrl).catch((error: unknown) => {
      logFailure("board load", error);
      throw error;
    }),
  });
  const view = board.data?.view ?? null;
  const data = useQuery({
    queryKey: ["blackboard", "data", gatewayUrl, view?.id ?? null],
    queryFn: () => (view ? loadData(gatewayUrl, view) : Promise.resolve({})).catch((error: unknown) => {
      logFailure("data load", error);
      throw error;
    }),
    enabled: view !== null,
  });
  return {
    space: board.data?.space ?? null,
    view,
    results: data.data ?? null,
    loaded: board.isSuccess,
    failed: board.isError || data.isError,
  };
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
