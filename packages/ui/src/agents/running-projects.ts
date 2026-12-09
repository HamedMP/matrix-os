import { useEffect, useRef, useState } from "react";
import type { AgentsInboxStore } from "./inbox-store.js";

export type ProjectsByComputer = ReadonlyMap<string, ReadonlyMap<string, string | null> | null>;

/** Workspace ids are scoped to a computer. Resolve project membership only when that grouping is visible. */
export function useRunningProjects(store: AgentsInboxStore, workspaceKey: string) {
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<{ store: AgentsInboxStore; key: string; projects: ProjectsByComputer } | null>(null);
  const latest = useRef(snapshot);
  useEffect(() => {
    if (!workspaceKey) return;
    const controller = new AbortController();
    const scope: Array<[string, string[]]> = JSON.parse(workspaceKey);
    async function read() {
      const previous = latest.current;
      const projects = new Map(previous?.store === store && previous.key === workspaceKey ? previous.projects : []);
      await Promise.all(scope.map(async ([id]) => {
        if (projects.get(id)) return;
        try {
          projects.set(id, await store.workspaceProjects(id, controller.signal));
        } catch (error: unknown) {
          if (controller.signal.aborted) return;
          console.warn("[agents] workspace projects unavailable:", error instanceof Error ? error.name : "unknown");
          projects.set(id, null);
        }
      }));
      if (!controller.signal.aborted) {
        latest.current = { store, key: workspaceKey, projects };
        setSnapshot(latest.current);
      }
    }
    void read();
    return () => controller.abort();
  }, [store, workspaceKey, attempt]);
  return { projects: snapshot?.store === store && snapshot.key === workspaceKey ? snapshot.projects : null,
    retry: () => setAttempt((previous) => previous + 1) };
}
