import type { MatrixClient } from "@matrix-os/client";
import { useEffect } from "react";
import { z } from "zod/v4";
import { create } from "zustand";
import { currentBearer, useClient } from "@/platform/client";
import { computerBase, gatewayUrl } from "./api";

/**
 * The projects on each computer (`GET /api/workspace/projects`): chat rows sit under their
 * project in the Studio tree (computer › project › chats), the master chat offers a project
 * scope, and a chat's menu can move it to another project. Cached per computer for a minute.
 */
export interface ChatProject { id: string; name: string; slug?: string }

const ProjectsSchema = z.object({
  projects: z.array(z.object({ id: z.string().min(1).max(160), name: z.string().min(1).max(200), slug: z.string().max(200).optional() }).passthrough()).max(500),
});

const FRESH_MS = 60_000;
const MAX_SLOTS = 16;

interface Entry { projects: readonly ChatProject[]; loadedAt: number; loading: boolean }
export const useProjectsStore = create<{ bySlot: Record<string, Entry> }>(() => ({ bySlot: {} }));

const EMPTY: readonly ChatProject[] = [];

export async function loadProjects(client: MatrixClient, slot: string): Promise<void> {
  const current = useProjectsStore.getState().bySlot[slot];
  if (current?.loading || (current && Date.now() - current.loadedAt < FRESH_MS)) return;
  const put = (entry: Entry) => {
    const bySlot = { ...useProjectsStore.getState().bySlot, [slot]: entry };
    const slots = Object.keys(bySlot);
    for (const old of slots.slice(0, Math.max(0, slots.length - MAX_SLOTS))) delete bySlot[old];
    useProjectsStore.setState({ bySlot });
  };
  put({ projects: current?.projects ?? EMPTY, loadedAt: current?.loadedAt ?? 0, loading: true });
  try {
    const [root, token] = await Promise.all([computerBase(client, slot)(), currentBearer()]);
    const response = await fetch(gatewayUrl(root, "/api/workspace/projects"), { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`projects ${response.status}`);
    const parsed = ProjectsSchema.parse(await response.json());
    put({ projects: parsed.projects.map((project) => ({ id: project.id, name: project.name, ...(project.slug ? { slug: project.slug } : {}) })), loadedAt: Date.now(), loading: false });
  } catch (error: unknown) {
    console.warn("[chat] projects unavailable", error instanceof Error ? error.name : "UnknownError");
    // Keep what we had; try again on the next read after a short pause.
    put({ projects: current?.projects ?? EMPTY, loadedAt: Date.now() - FRESH_MS + 10_000, loading: false });
  }
}

export function useChatProjects(slot: string): readonly ChatProject[] {
  const client = useClient();
  const projects = useProjectsStore((state) => state.bySlot[slot]?.projects ?? EMPTY);
  useEffect(() => { void loadProjects(client, slot); }, [client, slot]);
  return projects;
}

/** Projects of every listed computer, keyed by slot. */
export function useProjectsBySlot(slots: readonly string[]): Record<string, readonly ChatProject[]> {
  const client = useClient();
  const bySlot = useProjectsStore((state) => state.bySlot);
  const key = slots.join("|");
  useEffect(() => {
    for (const slot of key.split("|")) if (slot) void loadProjects(client, slot);
  }, [client, key]);
  const result: Record<string, readonly ChatProject[]> = {};
  for (const slot of slots) result[slot] = bySlot[slot]?.projects ?? EMPTY;
  return result;
}

export function projectLetter(name: string): string {
  return (name.match(/[A-Za-z0-9]/)?.[0] ?? "p").toLowerCase();
}
