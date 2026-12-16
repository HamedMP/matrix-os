/**
 * Changes across several views (spec 2797 → Concurrency: "switching every use
 * of a fork ... run in one transaction that checks every touched row's
 * revision; any conflict rolls back all of them").
 *
 * - `rewriteViews` locks the owner's live views in id order, asks `rewrite`
 *   for each view's ops and writes one revision per changed view.
 * - `revertRevisions` undoes exactly the revisions a batch wrote, by their
 *   stored inverse ops, only while each view is still at that revision.
 *
 * Each write still carries `WHERE revision = :base` (`writeRevision`), every
 * result is validated as a normal patch is, and a repeated mutation id skips
 * the views it already changed.
 */
import {
  BLACKBOARD_LIMITS,
  PatchError,
  applyPatchWithInverse,
  type BlackboardView,
  type JsonPatchOp,
} from "@matrix-os/contracts/blackboard";
import { BlackboardConflictError, BlackboardNotFoundError, BlackboardValidationError } from "./repository-errors.js";
import { validView, type BlackboardRepository, type ViewRow } from "./repository.js";
import { parseJson } from "./tables.js";

export interface BatchChange {
  viewId: string;
  revision: number;
  ops: JsonPatchOp[];
}

interface BatchMeta {
  mutationId: string;
  summary: string;
  author: "owner" | "kernel";
}

function recentIds(value: unknown): string[] {
  const parsed = parseJson<unknown>(value, []);
  return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
}

function apply(view: BlackboardView, ops: JsonPatchOp[]): { document: BlackboardView; inverse: JsonPatchOp[] } {
  try {
    return applyPatchWithInverse(view, ops);
  } catch (error) {
    if (error instanceof PatchError) throw new BlackboardValidationError([{ rule: "patch", message: error.message }]);
    throw error;
  }
}

export async function rewriteViews(
  repository: BlackboardRepository,
  ownerId: string,
  input: BatchMeta & {
    rewrite(view: BlackboardView): JsonPatchOp[];
    /** Revisions the caller saw: a view that moved on fails the whole batch. */
    baseRevisions?: Readonly<Record<string, number>>;
  },
): Promise<BatchChange[]> {
  return repository.kysely.transaction().execute(async (tx) => {
    const rows = await tx
      .selectFrom("blackboard_view").selectAll()
      .where("owner_id", "=", ownerId).where("deleted_at", "is", null)
      .orderBy("id").limit(BLACKBOARD_LIMITS.maxViewsPerSpace).forUpdate()
      .execute();
    const changes: BatchChange[] = [];
    for (const row of rows) {
      const expected = input.baseRevisions?.[row.id];
      if (expected !== undefined && expected !== Number(row.revision)) throw new BlackboardConflictError(Number(row.revision));
      if (recentIds(row.recent_mutation_ids).includes(input.mutationId)) continue;
      const current = parseJson<BlackboardView>(row.spec, {} as BlackboardView);
      const ops = input.rewrite(current);
      if (ops.length === 0) continue;
      changes.push(await write(repository, tx, row, current, ops, input));
    }
    return changes;
  });
}

export async function revertRevisions(
  repository: BlackboardRepository,
  ownerId: string,
  input: BatchMeta & { changes: ReadonlyArray<{ viewId: string; revision: number }> },
): Promise<BatchChange[]> {
  const ordered = [...new Map(input.changes.map((change) => [change.viewId, change])).values()].sort((a, b) => a.viewId.localeCompare(b.viewId));
  return repository.kysely.transaction().execute(async (tx) => {
    const changes: BatchChange[] = [];
    for (const target of ordered) {
      const row = await repository.liveRow(tx, ownerId, target.viewId, true);
      if (recentIds(row.recent_mutation_ids).includes(input.mutationId)) continue;
      if (Number(row.revision) !== target.revision || target.revision < 2) throw new BlackboardConflictError(Number(row.revision));
      const version = await tx
        .selectFrom("blackboard_view_version").select("inverse_ops")
        .where("view_id", "=", target.viewId).where("revision", "=", target.revision)
        .executeTakeFirst();
      if (!version) throw new BlackboardNotFoundError();
      const inverse = parseJson<JsonPatchOp[]>(version.inverse_ops, []);
      if (!Array.isArray(inverse) || inverse.length === 0) throw new BlackboardConflictError(Number(row.revision));
      changes.push(await write(repository, tx, row, parseJson<BlackboardView>(row.spec, {} as BlackboardView), inverse, input));
    }
    return changes;
  });
}

async function write(
  repository: BlackboardRepository,
  tx: Parameters<BlackboardRepository["writeRevision"]>[0],
  row: ViewRow,
  current: BlackboardView,
  ops: JsonPatchOp[],
  meta: BatchMeta,
): Promise<BatchChange> {
  const applied = apply(current, ops);
  if (applied.document.id !== row.id) throw new BlackboardValidationError([{ rule: "patch", message: "A view's id cannot change" }]);
  const next = validView(applied.document);
  repository.checkRules(next, meta.author);
  const { revision } = await repository.writeRevision(tx, row, next, ops, applied.inverse, meta);
  return { viewId: row.id, revision, ops };
}
