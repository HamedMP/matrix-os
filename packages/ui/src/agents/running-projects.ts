import { useEffect, useState } from "react";
import type { AgentsInboxStore } from "./inbox-store.js";

export type ProjectsByComputer = ReadonlyMap<string, ReadonlyMap<string, string | null> | null>;

/** Workspace ids are scoped to a computer. Resolve project membership only when that grouping is visible. */
export function useRunningProjects(store: AgentsInboxStore, workspaceKey: string) {
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<{ store: AgentsInboxStore; key: string; projects: ProjectsByComputer } | null>(null);
  useEffect(() => {
    if (!workspaceKey) return;
    const controller = new AbortController();
    const scope: Array<[string, string[]]> = JSON.parse(workspaceKey);
    async function read() {
      const projects = new Map<string, ReadonlyMap<string, string | null> | null>();
      for (let index = 0; index < scope.length && !controller.signal.aborted; index += 8) {
        await Promise.all(scope.slice(index, index + 8).map(async ([id]) => {
          try {
            const client = store.clientFor(id);
            projects.set(id, client ? await client.nodes.workspaceProjects(controller.signal) : null);
          } catch (error: unknown) {
            if (controller.signal.aborted) return;
            console.warn("[agents] workspace projects unavailable:", error instanceof Error ? error.name : "unknown");
            projects.set(id, null);
          }
        }));
      }
      if (!controller.signal.aborted) setSnapshot({ store, key: workspaceKey, projects });
    }
    void read();
    return () => controller.abort();
  }, [store, workspaceKey, attempt]);
  return { projects: snapshot?.store === store && snapshot.key === workspaceKey ? snapshot.projects : null,
    retry: () => setAttempt((previous) => previous + 1) };
}
