import type { RaceWorktrees } from "./service.js";

/** The worktree manager, as far as races use it (worktree-manager.ts). */
export interface RaceWorktreeManager {
  createWorktree(input: { projectSlug: string; branch: string; createBranch: true; baseRef?: string }): Promise<{ ok: true; worktree: { id: string; path: string } } | { ok: false }>;
  deleteWorktree(input: { projectSlug: string; worktreeId: string; confirmDirtyDelete: boolean }): Promise<{ ok: true } | { ok: false; error?: { code?: string } }>;
}

/**
 * Race worktrees over the worktree manager. Paths come only from the manager, never from input.
 * A racer's worktree is removed without `confirmDirtyDelete`, so the manager itself refuses one
 * that still has uncommitted work (or whose state it cannot read); only a scratch worktree that
 * never held anyone's work (`discardChanges`) may be forced away.
 */
export function createRaceWorktrees(options: {
  manager: RaceWorktreeManager;
  /** The project's configured default branch, or null when it has none. */
  defaultBranch?: (projectSlug: string) => Promise<string | null>;
}): RaceWorktrees {
  const { manager } = options;
  return {
    async create(input) {
      const result = await manager.createWorktree({ projectSlug: input.projectSlug, branch: input.branch, createBranch: true, ...(input.baseRef ? { baseRef: input.baseRef } : {}) });
      return result.ok ? { ok: true, id: result.worktree.id, path: result.worktree.path } : { ok: false };
    },
    async remove(input) {
      const result = await manager.deleteWorktree({ projectSlug: input.projectSlug, worktreeId: input.worktreeId, confirmDirtyDelete: input.discardChanges === true });
      if (!result.ok) console.warn("[agents] race worktree kept:", result.error?.code ?? "unknown");
      return result.ok;
    },
    ...(options.defaultBranch ? { defaultBaseRef: options.defaultBranch } : {}),
  };
}
