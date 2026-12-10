import type { ActivityInboxItem, WaitEdge } from "@matrix-os/contracts/agents-orchestration";
import { useCallback, useEffect, useState } from "react";
import { useClient } from "@/platform/client";
import { launchParams } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import type { ComputerReach } from "./activity-model";
import { FIXTURE_COUNTS, FIXTURE_EDGES, FIXTURE_ITEMS, FIXTURE_REACH } from "./fixtures";
import { FIXTURE_NODES } from "./running-fixtures";
import { visibleOnRunning, type NodeEntry } from "./running-model";
import { orFallback } from "@/platform/json";

const POLL_MS = 15_000;
const COMPUTER_TIMEOUT_MS = 10_000;

export interface ActivityEntry { item: ActivityInboxItem; slot: string }

export interface AgentsActivity {
  status: "loading" | "ready";
  entries: ActivityEntry[];
  edges: WaitEdge[];
  /** Every agent node, with the computer it was read from. */
  nodes: NodeEntry[];
  reach: ComputerReach[];
  counts: { running: number | null; board: number | null; rabbits: number | null; computers: number };
  reload(slot?: string): Promise<void>;
}

export type AgentsFixture = "figma" | "agents-partial" | null;
export function agentsFixture(): AgentsFixture {
  const name = launchParams.fixture;
  return name === "figma" || name === "agents-partial" ? name : null;
}

/**
 * Activity and agents from every computer (INB-5): each computer's inbox and nodes, read in parallel
 * with a deadline. A computer that does not answer is listed as unreachable rather than silently "caught up".
 */
export function useAgentsActivity(): AgentsActivity {
  const client = useClient();
  const { computers } = useComputers();
  const fixture = agentsFixture();
  const [state, setState] = useState<Omit<AgentsActivity, "reload">>(() => (fixture
    ? {
      status: "ready",
      entries: fixture === "figma" ? FIXTURE_ITEMS.map((item) => ({ item, slot: item.computerId ?? "primary" })) : [],
      edges: fixture === "figma" ? FIXTURE_EDGES : [],
      nodes: fixture === "figma" ? FIXTURE_NODES : [],
      reach: fixture === "agents-partial" ? FIXTURE_REACH : [],
      counts: { ...FIXTURE_COUNTS },
    }
    : { status: "loading", entries: [], edges: [], nodes: [], reach: [], counts: { running: null, board: null, rabbits: null, computers: 0 } }));

  const slots = computers.map((computer) => computer.slot).join(",");
  const reload = useCallback(async () => {
    if (fixture) return;
    const targets = computers.length ? computers : [{ slot: "primary", label: "Main computer" }];
    const results = await Promise.all(targets.map(async (computer) => {
      const started = performance.now();
      const remote = client.computer(computer.slot);
      try {
        const signal = AbortSignal.timeout(COMPUTER_TIMEOUT_MS);
        const [inbox, graph, nodes] = await Promise.all([
          remote.agents.inbox.list({ filter: "all", limit: 100 }, { signal }),
          remote.agents.waitGraph.get({}, { signal }).catch(orFallback("agents wait graph", { edges: [] as WaitEdge[] })),
          remote.agents.nodes.list({}, { signal }).catch((error: unknown) => {
            console.warn("[agents] nodes unavailable on a computer", error instanceof Error ? error.name : "UnknownError");
            return { nodes: [] };
          }),
        ]);
        const open = inbox.items.filter((item) => item.state === "open");
        return {
          reach: { slot: computer.slot, label: computer.label, state: "ok" as const, open: open.length, ms: Math.round(performance.now() - started) },
          entries: open.map((item) => ({ item, slot: computer.slot })),
          edges: graph.edges,
          nodes: nodes.nodes.map((node) => ({ node, slot: computer.slot })),
        };
      } catch (error: unknown) {
        console.warn("[agents] activity unavailable on a computer", error instanceof Error ? error.name : "UnknownError");
        return { reach: { slot: computer.slot, label: computer.label, state: "unreachable" as const, open: 0, ms: null }, entries: [], edges: [], nodes: [] };
      }
    }));
    const [rabbits, board] = await Promise.all([
      client.rabbits.list({ limit: 100 }).then((result) => result.rabbits.length).catch(orFallback<number | null>("agents rabbits count", null)),
      client.agents.goals.list({}).then((result) => result.program?.goalCount ?? result.goals.length).catch(orFallback<number | null>("agents goals count", null)),
    ]);
    const nodes = results.flatMap((result) => result.nodes);
    const now = new Date();
    setState({
      status: "ready",
      entries: results.flatMap((result) => result.entries),
      edges: results.flatMap((result) => result.edges),
      nodes,
      reach: results.map((result) => result.reach),
      counts: { running: nodes.filter((entry) => visibleOnRunning(entry.node, now)).length, board, rabbits, computers: results.filter((result) => result.reach.state === "ok").length },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `slots` stands for the computer list.
  }, [client, fixture, slots]);

  useEffect(() => {
    void reload();
    if (fixture) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [reload, fixture]);

  return { ...state, reload };
}
