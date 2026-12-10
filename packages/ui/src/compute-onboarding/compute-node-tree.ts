import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComputeNodesClient } from "@matrix-os/client";
import type { ComputeNode } from "@matrix-os/contracts/compute-nodes";
import type { TreeComputer } from "../studio/model/session-tree.js";
import type { ComputersPageEntry } from "../studio/computers/ComputersPage.js";
import { relativeAge } from "../studio/model/current-computer.js";
import { computeNodesClient } from "./default-client.js";
import { useLiveRefresh } from "../mission-control/use-live-refresh.js";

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

export interface ComputeNodesSnapshot {
  nodes: readonly ComputeNode[];
  at: number;
  /** The first read failed and nothing has loaded since. */
  failed: boolean;
}
const EMPTY: ComputeNodesSnapshot = { nodes: [], at: 0, failed: false };

/**
 * The bound compute client's nodes, refreshed every 30 s, with the time they arrived (so ages render without
 * reading the clock during render). A failed refresh keeps the last list (a node does not vanish on a blip);
 * disabling clears it.
 */
export function useComputeNodes({ enabled, client = computeNodesClient, intervalMs = DEFAULT_REFRESH_MS, now = Date.now }: {
  enabled: boolean;
  client?: () => Pick<ComputeNodesClient, "list">;
  intervalMs?: number;
  now?: () => number;
}): ComputeNodesSnapshot & { retry: () => void } {
  const [snapshot, setSnapshot] = useState<ComputeNodesSnapshot>(EMPTY);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const [busy, setBusy] = useState(false);
  const [failing, setFailing] = useState(false);
  // One read at a time: a list read slower than the interval lands instead of being aborted by the next tick.
  const inflight = useRef<AbortController | null>(null);
  // The newest client and clock, without restarting the poll when a caller passes fresh functions each render.
  const clientRef = useRef(client);
  const nowRef = useRef(now);
  useEffect(() => { clientRef.current = client; nowRef.current = now; });
  const refresh = useCallback(() => {
    if (inflight.current) return;
    const controller = new AbortController();
    inflight.current = controller;
    setBusy(true);
    clientRef.current().list({ signal: controller.signal }).then(
      (next) => {
        if (controller.signal.aborted) return;
        setFailing(false);
        setSnapshot({ nodes: next, at: nowRef.current(), failed: false });
      },
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[compute] nodes unavailable", cause instanceof Error ? cause.name : "UnknownError");
        setFailing(true);
        // A blip after a good read keeps that list; only a first read that never succeeded says so.
        setSnapshot((prev) => (prev.at === 0 ? { ...prev, failed: true } : prev));
      },
    ).finally(() => {
      if (inflight.current !== controller) return;
      inflight.current = null;
      setBusy(false);
    });
  }, []);
  useEffect(() => {
    if (!enabled) {
      setSnapshot(EMPTY);
      return undefined;
    }
    refresh();
    return () => { inflight.current?.abort(); inflight.current = null; };
  }, [enabled, attempt, refresh]);
  // Skips while a read is in flight, backs off while failing, pauses while the page is hidden.
  useLiveRefresh(refresh, { enabled, intervalMs, busy, failing });
  return useMemo(() => ({ ...snapshot, retry }), [snapshot, retry]);
}

/** The bound compute client's nodes as sidebar computers, refreshed every 30 s (see useComputeNodes). */
export function useComputeNodeComputers(options: Parameters<typeof useComputeNodes>[0]): TreeComputer[] {
  const snapshot = useComputeNodes(options);
  // Stable between refreshes, so the hosts' sidebar memos only rebuild when the nodes change.
  const { nodes, at } = snapshot;
  return useMemo(() => computeNodesToTree(nodes, at), [nodes, at]);
}

/**
 * Paired machines as Computers page cards, read from the sidebar's own source and behind the same flag, so the page
 * and the sidebar count the same computers (fid-harness on QA 9531bafebe: "Computers 1" beside a listed node).
 */
export function useComputeNodePageEntries(options: Parameters<typeof useComputeNodes>[0]): ComputersPageEntry[] {
  const tree = useComputeNodeComputers(options);
  return useMemo(() => tree.map((computer) => ({
    id: computer.id, label: computer.label, kind: computer.kind, kindLabel: "Paired machine", connection: computer.connection,
    lastSeen: computer.connection === "offline" ? computer.meta : undefined,
  })), [tree]);
}
