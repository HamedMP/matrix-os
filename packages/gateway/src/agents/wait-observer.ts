import { TerminalWaitCycleError, type TerminalWaitObserver } from "../terminal-agent/agents.js";
import { AgentsError } from "./errors.js";
import type { SpawnService, TabRef } from "./spawn-service.js";
import type { WaitGraphService } from "./wait-graph.js";

const party = async (spawn: SpawnService, ownerId: string, tab: TabRef) => {
  const node = await spawn.forTab(ownerId, tab);
  return { kind: "node" as const, id: node?.id ?? `tab:${tab.workspaceId}:${tab.tabId}`, name: (node?.name ?? "agent").slice(0, 64) };
};

/**
 * `wait-children` as wait-graph edges (spec 2782 LIV-3/4): the parent waits on each
 * child for as long as the wait runs. A wait that would close a cycle is refused;
 * any other wait-graph failure lets the wait run (the graph must never block work).
 */
export function createWaitObserver(options: { ownerId: string; spawn: SpawnService; waitGraph: WaitGraphService }): TerminalWaitObserver {
  return async (parent, children) => {
    const registered: string[] = [];
    const release = async () => {
      await Promise.allSettled(registered.map((id) => options.waitGraph.release(options.ownerId, id)));
    };
    try {
      const waiter = await party(options.spawn, options.ownerId, parent);
      for (const child of children.slice(0, 64)) {
        const target = await party(options.spawn, options.ownerId, child);
        const edge = await options.waitGraph.register(options.ownerId, { waiter, target, reason: "wait_children" });
        registered.push(edge.id);
      }
    } catch (error: unknown) {
      await release();
      if (error instanceof AgentsError && error.code === "wait_cycle") {
        throw new TerminalWaitCycleError(((error.detail as { cycle?: string[] } | undefined)?.cycle ?? []).slice(0, 64));
      }
      console.warn("[agents] wait edges unavailable:", error instanceof Error ? error.name : "unknown_error");
    }
    return release;
  };
}
