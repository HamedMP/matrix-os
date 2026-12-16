"use client";

/**
 * Runs host ops from block events in the shell (spec 2797 → Actions), the same
 * on every surface that draws the board: `view.open` and `view.back` move
 * through the owner's views (`open-view.ts`), `state.set` is an owner edit to
 * the open view's saved state through the view document, and `toast` is a
 * notice the host draws for a few seconds. Nothing here reaches the gateway's
 * actions route.
 */
import { useEffect, useState } from "react";
import type { BlackboardView, Space } from "@matrix-os/contracts/blackboard";
import type { ViewDocument } from "./document";
import { stateSetOps, type HostOp, type HostToast } from "./host-ops";
import { useOpenView } from "./open-view";

/** How long a toast stands. */
export const TOAST_MS = 4_000;
export const VIEW_NOT_IN_SPACE = "That view is not in this space.";

export interface HostOps {
  run(op: HostOp, view: BlackboardView): void;
  /** The toast the host draws now, if any. */
  toast: HostToast | null;
}

export function useHostOps(space: Space | null, doc: Pick<ViewDocument, "edit">): HostOps {
  // A fresh object per toast, so the same words shown twice stand again.
  const [toast, setToast] = useState<HostToast | null>(null);
  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  const run = (op: HostOp, view: BlackboardView) => {
    switch (op.op) {
      case "view.open": {
        // Only the owner's own views of this space; params do not reach the opened view yet.
        if (!space?.views.includes(op.input.view)) {
          console.warn("[blackboard] view.open refused: not in the space");
          setToast({ message: VIEW_NOT_IN_SPACE, tone: "failed" });
          return;
        }
        if (op.input.view !== view.id) useOpenView.getState().open(op.input.view);
        return;
      }
      case "view.back":
        useOpenView.getState().back();
        return;
      case "state.set": {
        const ops = stateSetOps(view, op.input);
        if (ops.length > 0) doc.edit(ops, "Changed what the view shows");
        return;
      }
      case "toast":
        setToast({ ...op.input });
        return;
    }
  };
  return { run, toast };
}
