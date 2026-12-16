"use client";

/**
 * Undo for the last compose turn (spec 2797 → Recovery): the composer's done
 * toast offers it after every turn that saved something. A view change is
 * undone with `restore(revision - 1)`; a theme or composer change by writing
 * the space's earlier settings back. The board and the toast change only
 * after the gateway confirms; a failed undo says so and leaves Versions as
 * the way back. A brand-new view has no earlier revision, so its first turn
 * offers no Undo unless it also changed the space.
 */
import { useState } from "react";
import { useStore } from "zustand";
import { useQueryClient } from "@tanstack/react-query";
import type { Space } from "@matrix-os/contracts/blackboard";
import type { ComposeClient } from "../compose/client";
import type { ViewDocument } from "../host/document";
import { spaceKey } from "../host/useBoard";
import { restoreRevision, revertSpace, spaceLooksChanged } from "./recovery";

const UNDO_FAILED = "Matrix could not undo that. Open Versions to go back.";

export interface UndoControl {
  /** Call as a turn starts: remembers how the space looked before it. */
  remember(space: Space | null): void;
  /** Undoes the last saved turn, or undefined when there is nothing to undo. */
  undo: (() => void) | undefined;
}

export function useUndo(gatewayUrl: string, compose: ComposeClient, doc: ViewDocument, space: Space | null): UndoControl {
  const queryClient = useQueryClient();
  const [before, setBefore] = useState<Space | null>(null);
  const committed = useStore(compose.store, (state) => state.committed);
  const spaceChanged = committed !== null && spaceLooksChanged(before, space);
  const viewChanged = committed?.revision != null && committed.revision > 1;

  const run = async () => {
    if (!committed) return;
    const earlier = before;
    let ok = true;
    if (viewChanged) ok = await restoreRevision(gatewayUrl, committed.viewId, committed.revision! - 1);
    if (ok && spaceChanged && earlier) ok = await revertSpace(gatewayUrl, earlier);
    if (!ok) {
      compose.settle({ kind: "error", message: UNDO_FAILED });
      return;
    }
    await queryClient.invalidateQueries({ queryKey: spaceKey(gatewayUrl) });
    if (doc.store.getState().viewId === committed.viewId) await doc.refresh();
    compose.settle({ kind: "done", note: "Undone" });
  };

  return {
    remember: setBefore,
    undo: committed && (viewChanged || spaceChanged) ? () => void run() : undefined,
  };
}
