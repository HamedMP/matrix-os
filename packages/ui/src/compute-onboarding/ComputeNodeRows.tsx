import { useCallback, useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Server } from "lucide-react";
import type { ComputeNode } from "@matrix-os/contracts/compute-nodes";
import { Button } from "../Button";
import { IconButton } from "../studio/primitives/IconButton";
import { Pill } from "../studio/primitives/Pill";
import { ComputerStatusPill } from "../owned-computers/ComputerStatusPill";
import { relativeAge } from "../studio/model/current-computer.js";
import { COMPUTE_NODE_TREE_PREFIX, useComputeNodes } from "./compute-node-tree.js";
import { ComputerIdentityMarkButton } from "../studio/computers/ComputerIdentityMarkButton.js";
import { studioHost } from "../studio/registry/studio-host.js";

/** Settings deep link to Add a computer's Diagnostics step (87.4), see section-redirects. */
const COMPUTER_DIAGNOSTICS_LINK = "computer-diagnostics";
const openDiagnostics = () => studioHost.host.openSettings(COMPUTER_DIAGNOSTICS_LINK);

type Connection = "connected" | "connecting" | "offline" | "needs-you";

/** The platform marks a node online while its signed heartbeats are fresh; one that never sent one is still connecting. */
function connectionOf(node: ComputeNode): Connection {
  if (node.issues.length > 0) return "needs-you";
  if (node.online) return "connected";
  return node.lastSeenAt === null ? "connecting" : "offline";
}

function subtitle(node: ComputeNode, connection: Connection, now: number): string {
  const transport = node.transport === "tailscale" ? "Tailscale" : "SSH";
  // Fixes live in Settings › Add a computer › Your computers › Health check.
  if (connection === "needs-you") return `${transport} · ${node.issues[0]!.message}`;
  if (connection === "connected") return `${transport} · matrix-node v${node.agentVersion}`;
  if (connection === "connecting") return `${transport} · waiting for its first heartbeat`;
  const age = relativeAge(node.lastSeenAt ?? undefined, now);
  return age ? `${transport} · last seen ${age} ago` : `${transport} · offline`;
}

/** One paired matrix-node machine as a compact row of "Your computers" (Figma 3g.8 `3049:12637`). */
export function ComputeNodeRow({ node, now, onOpen }: { node: ComputeNode; now: number; onOpen?: (node: ComputeNode) => void }) {
  const connection = connectionOf(node);
  return (
    <li className="mx-computers__row">
      <div className="mx-computers__main">
        {/* Figma section 89: the node's own mark (the sidebar's), and the way to change it. */}
        <ComputerIdentityMarkButton computerId={`${COMPUTE_NODE_TREE_PREFIX}${node.id}`} name={node.displayName} />
        <div className="min-w-0 flex-1">
          <span className="truncate text-sm font-medium">{node.displayName}</span>
          <p className="mt-1 truncate text-xs opacity-70">{subtitle(node, connection, now)}</p>
        </div>
        <div className="mx-computers__row-actions">
          {/* Figma 3g.8: the same status pill (dot + monitor mark) as every other Your computers row. */}
          {connection === "needs-you" ? <Pill tone="needs-you">Needs you</Pill> : <ComputerStatusPill status={connection} />}
          {/* The problem and its fix sit together (review on 9e704eddd1). */}
          {connection === "needs-you" ? <Button tone="studio" variant="ghost" size="sm" aria-label={`Fix ${node.displayName}`} onClick={openDiagnostics}>Fix</Button> : null}
          {onOpen ? <IconButton icon={ChevronRight} label={`Open ${node.displayName}`} onClick={() => onOpen(node)} /> : null}
        </div>
      </div>
    </li>
  );
}

/**
 * Paired matrix-node machines as rows for the "Your computers" card (OwnedComputersPanel `trailingRows`). No hero
 * and no skeletons: nothing renders while loading or while the flag is off; a failed first read is one Retry row.
 */
export function useComputeNodeRows({ onOpen, withDetail = false, ...options }: Parameters<typeof useComputeNodes>[0] & {
  onOpen?: (node: ComputeNode) => void;
  /** The host renders the selected node's detail: rows get the 3g.8 chevron that opens it. */
  withDetail?: boolean;
}): {
  rows: ReactNode[];
  /** The listed nodes (e.g. for the 3g.8 Defaults computer choices); empty while loading or after a failed read. */
  nodes: readonly ComputeNode[];
  /** The node whose detail is open (3g.8 chevron), from the latest list; null when none is or it went away. */
  selected: ComputeNode | null;
  closeDetail: () => void;
  /** Re-read the list, e.g. after a node was removed from its detail. */
  refresh: () => void;
  at: number;
} {
  const { nodes, at, failed, retry } = useComputeNodes(options);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const open = useCallback((node: ComputeNode) => setSelectedId(node.id), []);
  const closeDetail = useCallback(() => setSelectedId(null), []);
  const rows = useMemo(() => {
    if (failed) return [<ComputeNodesFailedRow key="compute-nodes-failed" onRetry={retry} />];
    const openRow = onOpen ?? (withDetail ? open : undefined);
    return nodes.map((node) => <ComputeNodeRow key={node.id} node={node} now={at} onOpen={openRow} />);
  }, [nodes, at, failed, retry, onOpen, withDetail, open]);
  const selected = selectedId === null ? null : nodes.find((node) => node.id === selectedId) ?? null;
  return { rows, nodes: failed ? [] : nodes, selected, closeDetail, refresh: retry, at };
}

/** A first read that failed: said once, quietly, with Retry (no skeletons, no stale placeholders). */
function ComputeNodesFailedRow({ onRetry }: { onRetry: () => void }) {
  return (
    <li className="mx-computers__row">
      <div className="mx-computers__main">
        <span className="mx-computers__mark" aria-hidden="true"><Server size={16} strokeWidth={1.75} /></span>
        <p className="min-w-0 flex-1 truncate text-xs opacity-70">Couldn't load paired computers</p>
        <div className="mx-computers__row-actions">
          <Button tone="studio" variant="ghost" size="sm" onClick={onRetry}>Retry</Button>
        </div>
      </div>
    </li>
  );
}
