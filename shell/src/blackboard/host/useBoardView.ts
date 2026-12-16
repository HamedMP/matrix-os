"use client";

/**
 * The view the board draws: the open view (the space's home), the owner's
 * unsaved edits on top, the running turn's draft on top of those, and the
 * view's source results. `editable` is what the owner's own edits apply to;
 * `view` is what is drawn.
 */
import { useEffect, useMemo } from "react";
import { useStore } from "zustand";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import type { SourceResults } from "./Renderer";
import { shownView } from "./document";
import { useViewData } from "./useBoard";
import { drawnView, type BlackboardRuntime } from "./useBlackboardRuntime";

export interface DrawnBoard {
  viewId: string | null;
  editable: BlackboardView | null;
  view: BlackboardView | null;
  drafted: boolean;
  results: SourceResults | null;
  failed: boolean;
  /** A fixed message about the owner's unsaved edits. */
  notice: string | null;
}

export function useBoardView(gatewayUrl: string, { doc, compose, socket }: BlackboardRuntime, home: { loaded: boolean; viewId: string | null }): DrawnBoard {
  const viewId = useStore(doc.store, (state) => state.viewId);
  const base = useStore(doc.store, (state) => state.base);
  const local = useStore(doc.store, (state) => state.local);
  const docFailed = useStore(doc.store, (state) => state.status === "failed");
  const notice = useStore(doc.store, (state) => state.notice);
  const draft = useStore(compose.store, (state) => state.draft);

  useEffect(() => {
    if (home.loaded) void doc.open(home.viewId);
  }, [doc, home.loaded, home.viewId]);

  // Applying patches clones the view: only when its inputs change.
  const editable = useMemo(() => shownView({ base, local }), [base, local]);
  const { view, drafted } = useMemo(() => drawnView(editable, draft), [editable, draft]);
  const data = useViewData(gatewayUrl, base, socket);
  return { viewId, editable, view, drafted, results: data.results, failed: docFailed || data.failed, notice };
}
