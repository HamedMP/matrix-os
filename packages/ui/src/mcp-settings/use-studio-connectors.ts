"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  STUDIO_CONNECTORS_LOAD_ERROR, type StudioConnector, type StudioConnectorsResult, type StudioConnectorsSource,
} from "./studio-connectors.js";

const EMPTY: readonly StudioConnector[] = [];

export interface StudioConnectorsState {
  status: "idle" | "loading" | "ready" | "error";
  connectors: readonly StudioConnector[];
  error: string | null;
  refresh(): void;
}

/** Pass the current signed-in owner's key and a stable source bound to that same session. */
export function useStudioConnectors(source: StudioConnectorsSource | null, ownerKey: string | null): StudioConnectorsState {
  const [generation, setGeneration] = useState(0);
  const refresh = useCallback(() => setGeneration(value => value + 1), []);
  const request = useMemo(() => source && ownerKey ? { source, ownerKey, generation } : null,
    [source, ownerKey, generation]);
  const [snapshot, setSnapshot] = useState<{ request: NonNullable<typeof request>; result: StudioConnectorsResult } | null>(null);

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const publish = (result: StudioConnectorsResult) => {
      if (!controller.signal.aborted) setSnapshot({ request, result });
    };
    void request.source.list(controller.signal).then(publish, (error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[studio-connectors] read failed", error instanceof Error ? error.name : "UnknownError");
      publish({ status: "error", connectors: EMPTY, error: STUDIO_CONNECTORS_LOAD_ERROR });
    });
    return () => controller.abort();
  }, [request]);

  if (!request) return { status: "idle", connectors: EMPTY, error: null, refresh };
  if (snapshot?.request !== request) return { status: "loading", connectors: EMPTY, error: null, refresh };
  return { ...snapshot.result, refresh };
}
