import { useEffect, useState } from "react";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import type { ApiClient } from "./api";
import { parseProject, type Project } from "../stores/board";
import { useConnection } from "../stores/connection";
import { useRuntimeComputers } from "../stores/runtime-computers";

const MAX_PROJECTS = 1_000;
const READ_TIMEOUT_MS = 10_000;

/**
 * The runtime slot to read for the right panel's computer, when it is another Matrix computer in the inventory; null
 * for the connected one (its projects are already loaded), This computer, SSH machines and unknown slots, so nothing is
 * ever read through a client that would answer for a different computer.
 */
export function scopedComputerSlot(computerId: string, connectedSlot: string, computers: readonly { runtimeSlot: string }[]): string | null {
  if (computerId === studioComputerIdForSlot(connectedSlot)) return null;
  return computers.find((computer) => studioComputerIdForSlot(computer.runtimeSlot) === computerId)?.runtimeSlot ?? null;
}

/** A computer's project list through that computer's own client (`/api/workspace/projects`), malformed rows dropped. */
export async function readComputerProjects(client: ApiClient, signal: AbortSignal): Promise<Project[]> {
  const response = await client.get<{ projects?: unknown }>("/api/workspace/projects", { signal, timeoutMs: READ_TIMEOUT_MS });
  const rows = Array.isArray(response?.projects) ? response.projects.slice(0, MAX_PROJECTS) : [];
  return rows.flatMap((row) => {
    const project = parseProject(row);
    return project ? [project] : [];
  });
}

/**
 * P1 (Tests & CI host follow-up): the projects of the right panel's computer when it is another Matrix computer B,
 * read through B's runtime client so B's folders resolve on B (never A's). Null until read, when the read fails, and
 * for the connected computer.
 */
export function useScopedComputerProjects(computerId: string): readonly Project[] | null {
  const api = useConnection((state) => state.api);
  const connectedSlot = useConnection((state) => state.runtimeSlot ?? "primary");
  const authGeneration = useConnection((state) => state.authGeneration);
  const computers = useRuntimeComputers((state) => state.computers);
  const slot = scopedComputerSlot(computerId, connectedSlot, computers);
  const key = api && slot ? `${authGeneration}|${slot}` : null;
  const [loaded, setLoaded] = useState<{ key: string; projects: readonly Project[] } | null>(null);
  useEffect(() => {
    if (!api || !slot || !key) return;
    const controller = new AbortController();
    readComputerProjects(api.forRuntime(slot), controller.signal).then(
      (projects) => { if (!controller.signal.aborted) setLoaded({ key, projects }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[studio] projects for the panel's computer unavailable:", error instanceof Error ? error.name : "UnknownError");
      },
    );
    return () => controller.abort();
  }, [api, slot, key]);
  return key && loaded?.key === key ? loaded.projects : null;
}
