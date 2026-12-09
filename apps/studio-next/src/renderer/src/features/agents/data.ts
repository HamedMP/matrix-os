import type { ActivityInboxItem, AgentNode, WaitEdge } from "@matrix-os/contracts/agents-orchestration";
import { useCallback, useEffect, useState } from "react";
import { useClient } from "@/platform/client";
import { launchParams } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import type { ComputerReach } from "./activity-model";
import { FIXTURE_COUNTS, FIXTURE_EDGES, FIXTURE_ITEMS, FIXTURE_REACH } from "./fixtures";

const POLL_MS = 15_000;
const COMPUTER_TIMEOUT_MS = 10_000;

export interface ActivityEntry { item: ActivityInboxItem; slot: string }

export interface AgentsActivity {
  status: "loading" | "ready";
  entries: ActivityEntry[];
  edges: WaitEdge[];
  nodes: AgentNode[];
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
 * Activity from every computer (INB-5): each computer's inbox, read in parallel with a deadline.
 * A computer that does not answer is listed as unreachable rather than silently "caught up".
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
      nodes: [],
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
          remote.agents.waitGraph.get({}, { signal }).catch(() => ({ edges: [] as WaitEdge[] })),
          remote.agents.nodes.list({}, { signal }).catch(() => ({ nodes: [] as AgentNode[] })),
        ]);
        const open = inbox.items.filter((item) => item.state === "open");
        return {
          reach: { slot: computer.slot, label: computer.label, state: "ok" as const, open: open.length, ms: Math.round(performance.now() - started) },
          entries: open.map((item) => ({ item, slot: computer.slot })),
          edges: graph.edges,
          nodes: nodes.nodes,
        };
      } catch (error: unknown) {
        console.warn("[agents] activity unavailable on a computer", error instanceof Error ? error.name : "UnknownError");
        return { reach: { slot: computer.slot, label: computer.label, state: "unreachable" as const, open: 0, ms: null }, entries: [], edges: [], nodes: [] };
      }
    }));
    const rabbits = await client.rabbits.list({ limit: 100 }).then((result) => result.rabbits.length).catch(() => null);
    const nodes = results.flatMap((result) => result.nodes);
    setState({
      status: "ready",
      entries: results.flatMap((result) => result.entries),
      edges: results.flatMap((result) => result.edges),
      nodes,
      reach: results.map((result) => result.reach),
      counts: { running: nodes.length, board: null, rabbits, computers: results.filter((result) => result.reach.state === "ok").length },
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
