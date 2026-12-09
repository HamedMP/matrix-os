import { useEffect, useMemo, useRef, useState } from "react";
import type { ComputeNodesClient } from "@matrix-os/client";
import type { ComputeNode } from "@matrix-os/contracts/compute-nodes";
import type { TreeComputer } from "../studio/model/session-tree.js";
import { relativeAge } from "../studio/model/current-computer.js";
import { computeNodesClient } from "./default-client.js";

/** Sidebar ids for paired matrix-node machines. Never `ssh:`, which starts herdr-core SSH terminals. */
export const COMPUTE_NODE_TREE_PREFIX = "node:";
const DEFAULT_REFRESH_MS = 30_000;

/** Paired matrix-node machines as rows in Studio's computers sidebar (Figma 87.x, sidebar computers group). */
export function computeNodesToTree(nodes: readonly ComputeNode[], now: number): TreeComputer[] {
  return nodes.map((node): TreeComputer => {
    const transport = node.transport === "tailscale" ? "tailscale" : "ssh";
    const age = node.online ? undefined : relativeAge(node.lastSeenAt ?? undefined, now);
    return {
      id: `${COMPUTE_NODE_TREE_PREFIX}${node.id}`, label: node.displayName, kind: "ssh",
      connection: node.online ? "connected" : "offline",
      meta: node.online ? transport : age ? `${age} ago` : "offline",
      ...(node.online ? {} : { stale: true }),
      projects: [],
    };
  });
}

/**
 * The bound compute client's nodes as sidebar computers, refreshed every 30 s. A failed refresh keeps the
 * last list (a node does not vanish on a blip); disabling clears it.
 */
export function useComputeNodeComputers({ enabled, client = computeNodesClient, intervalMs = DEFAULT_REFRESH_MS, now = Date.now }: {
  enabled: boolean;
  client?: () => Pick<ComputeNodesClient, "list">;
  intervalMs?: number;
  now?: () => number;
}): TreeComputer[] {
  // The nodes with the time they arrived, so ages render without reading the clock during render.
  const [snapshot, setSnapshot] = useState<{ nodes: readonly ComputeNode[]; at: number }>({ nodes: [], at: 0 });
  // The newest client and clock, without restarting the poll when a caller passes fresh functions each render.
  const clientRef = useRef(client);
  const nowRef = useRef(now);
  useEffect(() => { clientRef.current = client; nowRef.current = now; });
  useEffect(() => {
    if (!enabled) {
      setSnapshot({ nodes: [], at: 0 });
      return undefined;
    }
    let current: AbortController | null = null;
    const refresh = () => {
      current?.abort();
      const controller = new AbortController();
      current = controller;
      clientRef.current().list({ signal: controller.signal }).then(
        (next) => { if (!controller.signal.aborted) setSnapshot({ nodes: next, at: nowRef.current() }); },
        (cause: unknown) => {
          if (!controller.signal.aborted) console.warn("[compute] sidebar nodes unavailable", cause instanceof Error ? cause.name : "UnknownError");
        },
      );
    };
    refresh();
    const timer = setInterval(refresh, intervalMs);
    return () => { clearInterval(timer); current?.abort(); };
  }, [enabled, intervalMs]);
  // Stable between refreshes, so the hosts' sidebar memos only rebuild when the nodes change.
  return useMemo(() => computeNodesToTree(snapshot.nodes, snapshot.at), [snapshot]);
}
