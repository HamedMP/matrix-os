/**
 * `views_commit` (spec 2797 → Concurrency). The view write and any staged space
 * change commit in one transaction, or neither does. A view the owner changed
 * during the turn is rebased once when the changes touch different nodes;
 * otherwise the turn fails with the owner's edit kept. A space the owner
 * changed during the turn is never overwritten.
 */
import type { Transaction } from "kysely";
import { BlackboardConflictError, BlackboardValidationError, type BlackboardRepository } from "./repository.js";
import { rebaseDraft, type DraftIssue, type TurnDraft } from "./compose-drafts.js";
import type { BlackboardDatabase } from "./tables.js";

export type CommitOutcome =
  | { ok: true; viewId: string; revision: number | null; created: boolean; spaceRevision: number | null }
  | { ok: false; code: "invalid"; issues: DraftIssue[] }
  | { ok: false; code: "view_changed" | "space_changed" | "nothing" };

class ViewConflict extends Error {}
class SpaceConflict extends Error {}

export async function commitDraft(input: {
  repository: BlackboardRepository;
  ownerId: string;
  turnId: string;
  draft: TurnDraft;
  summary: string;
  turnText: string;
  /** The critic's revision pass commits under its own mutation ids. */
  revisionPass?: boolean;
}): Promise<CommitOutcome> {
  const { draft } = input;
  if (!draft.changed) return { ok: false, code: "nothing" };
  let baseRevision = draft.baseRevision;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await write(input, baseRevision);
    } catch (error) {
      if (error instanceof BlackboardValidationError) {
        return { ok: false, code: "invalid", issues: error.issues.slice(0, 30).map(({ rule, message, nodeId }) => ({ rule, message, ...(nodeId ? { nodeId } : {}) })) };
      }
      if (error instanceof SpaceConflict) return { ok: false, code: "space_changed" };
      if (!(error instanceof ViewConflict) || attempt > 0) {
        if (error instanceof ViewConflict) return { ok: false, code: "view_changed" };
        throw error;
      }
      const current = await input.repository.getView(input.ownerId, draft.viewId);
      if (!rebaseDraft(draft, current.view)) return { ok: false, code: "view_changed" };
      baseRevision = current.revision;
    }
  }
  return { ok: false, code: "view_changed" };
}

async function lockedSpaceRevision(tx: Transaction<BlackboardDatabase>, repository: BlackboardRepository, ownerId: string): Promise<{ revision: number; home: string | null }> {
  await repository.getOrCreateSpace(ownerId, tx);
  const row = await tx.selectFrom("blackboard_space").select(["revision", "home_view_id"]).where("owner_id", "=", ownerId).forUpdate().executeTakeFirstOrThrow();
  return { revision: Number(row.revision), home: row.home_view_id };
}

async function write(input: Parameters<typeof commitDraft>[0], baseRevision: number | null): Promise<CommitOutcome> {
  const { repository, ownerId, turnId, draft } = input;
  const tag = input.revisionPass ? "_pass2" : "";
  return repository.kysely.transaction().execute(async (tx) => {
    const space = await lockedSpaceRevision(tx, repository, ownerId);
    if (draft.space && space.revision !== draft.space.baseRevision) throw new SpaceConflict();

    let revision: number | null = null;
    if (draft.ops.length > 0 && draft.isNew) {
      const { id: _id, ...spec } = draft.doc;
      const created = await repository.createView(ownerId, {
        kind: draft.doc.kind, name: draft.doc.name, spec, createdBy: "kernel", turnText: input.turnText, id: draft.viewId, turnId,
      }, tx);
      revision = created.revision;
    } else if (draft.ops.length > 0) {
      try {
        ({ revision } = await repository.patchView(ownerId, draft.viewId, {
          baseRevision: baseRevision ?? 0, mutationId: `${turnId}_view${tag}`, ops: draft.ops, summary: input.summary, author: "kernel", turnId, turnText: input.turnText,
        }, tx));
      } catch (error) {
        if (error instanceof BlackboardConflictError) throw new ViewConflict();
        throw error;
      }
    }

    const created = draft.isNew && revision !== null;
    const patch = { ...(draft.space?.patch ?? {}), ...(created && space.home === null && !draft.space?.patch.home ? { home: draft.viewId } : {}) };
    let spaceRevision: number | null = null;
    if (Object.keys(patch).length > 0) {
      const current = await lockedSpaceRevision(tx, repository, ownerId);
      const views = patch.views && created ? [...patch.views, draft.viewId] : patch.views;
      try {
        ({ revision: spaceRevision } = await repository.patchSpace(ownerId, {
          baseRevision: current.revision, mutationId: `${turnId}_space${tag}`, patch: { ...patch, ...(views ? { views } : {}) },
        }, tx));
      } catch (error) {
        if (error instanceof BlackboardConflictError) throw new SpaceConflict();
        throw error;
      }
    }
    return { ok: true, viewId: draft.viewId, revision, created, spaceRevision };
  });
}
