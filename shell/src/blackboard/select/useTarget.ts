"use client";

/**
 * What the composer acts on: the node picked with "Change with Matrix" when
 * it is in the drawn view, named for the composer's chip; and the node to
 * outline (the target, or the node whose menu is open).
 */
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import { useSelection } from "./store";
import { nodeLabel } from "./tree";

export function useComposerTarget(view: BlackboardView | null): { nodeId: string | null; label: string | null; outlined: string | null } {
  const target = useSelection((state) => state.target);
  const menuNodeId = useSelection((state) => state.menu?.nodeId ?? null);
  const nodeId = target && view && target.viewId === view.id ? target.nodeId : null;
  const label = nodeId && view ? nodeLabel(view, nodeId) : null;
  return { nodeId: label ? nodeId : null, label, outlined: nodeId ?? menuNodeId };
}
