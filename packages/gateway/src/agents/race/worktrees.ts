import type { RaceWorktrees } from "./service.js";

/** The worktree manager, as far as races use it (worktree-manager.ts). */
export interface RaceWorktreeManager {
  createWorktree(input: { projectSlug: string; branch: string; createBranch: true; baseRef?: string }): Promise<{ ok: true; worktree: { id: string; path: string } } | { ok: false }>;
  deleteWorktree(input: { projectSlug: string; worktreeId: string; confirmDirtyDelete: boolean; neverForce?: boolean }): Promise<{ ok: true } | { ok: false; error?: { code?: string } }>;
}

/**
 * Race worktrees over the worktree manager. Paths come only from the manager, never from input.
 * A racer's worktree is removed with `neverForce`: the manager refuses one that still holds any
 * uncommitted, untracked or ignored file (or whose state it cannot read), removes it without
 * `--force` and never deletes the folder itself. Only a scratch worktree that never held
 * anyone's work (`discardChanges`) may be forced away.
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
      const result = await manager.deleteWorktree(input.discardChanges === true
        ? { projectSlug: input.projectSlug, worktreeId: input.worktreeId, confirmDirtyDelete: true }
        : { projectSlug: input.projectSlug, worktreeId: input.worktreeId, confirmDirtyDelete: false, neverForce: true });
      if (!result.ok) console.warn("[agents] race worktree kept:", result.error?.code ?? "unknown");
      return result.ok;
    },
    ...(options.defaultBranch ? { defaultBaseRef: options.defaultBranch } : {}),
  };
}
