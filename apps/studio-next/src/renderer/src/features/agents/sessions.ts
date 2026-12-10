import type { MatrixClient } from "@matrix-os/client";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { Bot } from "lucide-react";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useClient } from "@/platform/client";
import type { SessionRow } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import { useProjectsStore } from "@/features/studio/projects";
import { openTerminal } from "@/features/terminals/actions";
import { factsKey } from "@/features/terminals/model";
import { useTerminals } from "@/features/terminals/store";
import { ago, nodeStatus, visibleOnRunning, type NodeEntry } from "./running-model";
import { useAgentsView } from "./store";

/**
 * Agent rows for the Studio "All computers" tree (Figma 3b.1: "ux-pass · codex  Needs you"): every
 * computer's agent nodes (`agents.nodes.list`), read once per window every 15 s. An agent whose
 * terminal is already a terminal row shows there (with the same status); the rest go under Agents.
 */
const POLL_MS = 15_000;
const COMPUTER_TIMEOUT_MS = 10_000;
const MAX_NODES = 500;

interface AgentNodesState {
  entries: readonly NodeEntry[];
  refresh(client: MatrixClient, slots: readonly string[]): Promise<void>;
}

let inflight: Promise<void> | null = null;

export const useAgentNodes = create<AgentNodesState>((set) => ({
  entries: [],
  refresh(client, slots) {
    inflight ??= (async () => {
      try {
        const results = await Promise.all(slots.map(async (slot) => {
          try {
            const reply = await client.computer(slot).agents.nodes.list({}, { signal: AbortSignal.timeout(COMPUTER_TIMEOUT_MS) });
            return reply.nodes.map((node) => ({ node, slot }));
          } catch (error: unknown) {
            console.warn("[agents] sidebar nodes unavailable on a computer", slot, error instanceof Error ? error.name : "UnknownError");
            return null;
          }
        }));
        // A computer that didn't answer keeps its last rows instead of dropping them for 15 s.
        const previous = useAgentNodes.getState().entries;
        const entries = slots.flatMap((slot, index) => results[index] ?? previous.filter((entry) => entry.slot === slot)).slice(0, MAX_NODES);
        set({ entries });
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  },
}));

/** Pure: the sidebar row of one agent node. Exported for tests. */
export function agentRow(
  entry: NodeEntry,
  now: Date,
  projectsBySlot: Readonly<Record<string, readonly { id: string; name: string; slug: string }[]>>,
  hasTerminal: boolean,
): SessionRow {
  const { node, slot } = entry;
  const status = nodeStatus(node);
  const harness = node.harness ?? node.template ?? null;
  const label = node.labels.project?.trim().toLowerCase();
  const project = label ? projectsBySlot[slot]?.find((candidate) => candidate.slug === label || candidate.name.toLowerCase() === label) : undefined;
  const failedMeta = node.exitCode !== null && node.exitCode !== 0 ? `exit ${node.exitCode}` : "Failed";
  return {
    id: `agent:${slot}:${node.id}`,
    computer: slot,
    ...(project ? { project: { id: `${slot}:${project.id}`, name: project.name } } : {}),
    icon: Bot,
    title: harness && !node.name.toLowerCase().includes(harness.toLowerCase()) ? `${node.name} · ${harness}` : node.name,
    status,
    meta: status === "needs-you" ? "Needs you" : status === "failed" ? failedMeta : status === "done" ? "Done" : ago(node.lastProgressAt, now),
    ...(status === "needs-you" ? { metaTone: "needs-you" as const } : status === "failed" ? { metaTone: "failed" as const } : {}),
    open: (ctx) => {
      if (hasTerminal && node.workspaceId && node.tabId) {
        openTerminal(ctx, { computer: slot, workspaceId: node.workspaceId, tabId: node.tabId });
        return;
      }
      useAgentsView.getState().setTab("running");
      ctx.setRail("agents");
    },
  };
}

const terminalKeyOf = (node: AgentNode, slot: string): string | null =>
  node.workspaceId && node.tabId ? factsKey(slot, node.workspaceId, node.tabId) : null;

export function useAgentRows(): readonly SessionRow[] {
  const client = useClient();
  const { computers } = useComputers();
  const fixture = fixtureActive("figma");
  const key = fixture ? "" : computers.filter((computer) => computer.kind !== "this-mac" && computer.health !== "offline").map((computer) => computer.slot).join(",");
  useEffect(() => {
    if (!key) return;
    const slots = key.split(",");
    const refresh = () => { if (document.visibilityState === "visible") void useAgentNodes.getState().refresh(client, slots); };
    void useAgentNodes.getState().refresh(client, slots);
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [client, key]);
  const entries = useAgentNodes((state) => state.entries);
  const facts = useTerminals((state) => state.facts);
  const projects = useProjectsStore((state) => state.byComputer);
  return useMemo(() => {
    if (fixture) return [];
    const now = new Date();
    return entries
      .filter((entry) => visibleOnRunning(entry.node, now))
      .flatMap((entry) => {
        const terminal = terminalKeyOf(entry.node, entry.slot);
        const live = terminal ? facts[terminal] : undefined;
        // Its terminal is already a row with the same live status: one row per session.
        if (live && live.state === "live") return [];
        return [agentRow(entry, now, projects, Boolean(live))];
      });
  }, [entries, facts, projects, fixture]);
}
