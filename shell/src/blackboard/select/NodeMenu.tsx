"use client";

/**
 * The host's context menu for a block (spec 2797 → Component registry:
 * "`menu` is not a block"). Every block gets the same "Change with Matrix"
 * entry, which makes it the composer's target; Move up and Move down are the
 * owner's own edits, shown at once and saved. Fork entries (rung 4) follow
 * (`ForkMenuItems`). Drawn in the host layer at the
 * pointer, never inside the view frame, so no view can cover or imitate it.
 */
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import { ArrowDownIcon, ArrowUpIcon, SparklesIcon } from "../../lib/hugeicons";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@matrix-os/ui/dropdown-menu";
import { ForkMenuItems } from "./ForkMenuItems";
import { useSelection } from "./store";
import type { ForkControl } from "./useForks";
import { locate, moveOps, nodeLabel } from "./tree";

export interface NodeMenuProps {
  /** The view as drawn, drafts included: where the node is found and named. */
  view: BlackboardView | null;
  /** The view the owner's edits apply to (no draft): what can move. */
  editable: BlackboardView | null;
  onMove(nodeId: string, delta: -1 | 1): void;
  /** Fork entries; left out in safe mode, which draws no owner-made blocks. */
  forks?: ForkControl;
}

export function NodeMenu({ view, editable, onMove, forks }: NodeMenuProps) {
  const menu = useSelection((state) => state.menu);
  const closeMenu = useSelection((state) => state.closeMenu);
  const select = useSelection((state) => state.select);
  const located = menu && view && menu.viewId === view.id ? locate(view, menu.nodeId) : null;
  if (!menu || !view || !located) return null;
  const { viewId, nodeId } = menu;
  const canUp = editable ? moveOps(editable, nodeId, -1) !== null : false;
  const canDown = editable ? moveOps(editable, nodeId, 1) !== null : false;

  return (
    <DropdownMenu
      key={`${nodeId}:${menu.x}:${menu.y}`}
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open) closeMenu();
      }}
    >
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="bb-node-anchor" style={{ left: menu.x, top: menu.y }} />
      </DropdownMenuTrigger>
      {/* Not portalled: the menu stays in the host layer and reads the owner's theme tokens. */}
      <DropdownMenuContent portal={false} align="start" className="bb-menu" aria-label={nodeLabel(view, nodeId) ?? "Block"} data-host-surface="menu">
        <DropdownMenuItem onSelect={() => select({ viewId, nodeId })}>
          <SparklesIcon aria-hidden />
          Change with Matrix
        </DropdownMenuItem>
        {canUp ? (
          <DropdownMenuItem onSelect={() => onMove(nodeId, -1)}>
            <ArrowUpIcon aria-hidden />
            Move up
          </DropdownMenuItem>
        ) : null}
        {canDown ? (
          <DropdownMenuItem onSelect={() => onMove(nodeId, 1)}>
            <ArrowDownIcon aria-hidden />
            Move down
          </DropdownMenuItem>
        ) : null}
        {forks ? <ForkMenuItems type={located.node.type} forks={forks} /> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
