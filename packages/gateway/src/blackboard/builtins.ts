/**
 * Built-in views (spec 2797 → Today's Matrix, rebuilt with views): Chats is a
 * `kind: chat` view and Settings a `kind: os` view, one of each per owner,
 * that the owner can reshape like any other. Settings' credential and money
 * sections are never part of the view: the shell's host draws them.
 * Its default lives in the OS-owned `home/shell-templates/<id>.json`; the
 * owner's copy is an ordinary view whose `forked_from` is `builtin:<id>`, so
 * it keeps a link to its origin (spec → The change ladder, rung 4).
 *
 * `ensureBuiltinView` returns the owner's live copy or creates it from the
 * template, inside a transaction that holds the owner's space row. A unique
 * index on live copies backs that up: when two shells race anyway, the loser
 * reads the winner's copy. It never changes the space's home. A soft-deleted
 * copy is not reused: the next open makes a fresh one.
 */
import { z } from "zod/v4";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import type { BlackboardRepository } from "./repository.js";
import { readTemplateJson, StarterTemplateError, viewTemplate, type ViewTemplate } from "./starters.js";

export const BUILTIN_VIEW_KINDS = { chats: "chat", settings: "os" } as const satisfies Record<string, BlackboardView["kind"]>;
export type BuiltinViewId = keyof typeof BUILTIN_VIEW_KINDS;
export const BuiltinViewIdSchema = z.enum(Object.keys(BUILTIN_VIEW_KINDS) as [BuiltinViewId, ...BuiltinViewId[]]);

/** The origin recorded on the owner's copy of a built-in view. */
export const builtinOrigin = (id: BuiltinViewId) => `builtin:${id}`;

/** Reads a built-in view's default from `<home>/shell-templates/<id>.json`. */
export class BuiltinViewLibrary {
  constructor(private readonly options: { homePath: string }) {}

  async load(id: BuiltinViewId): Promise<ViewTemplate> {
    const builtinId = BuiltinViewIdSchema.parse(id);
    const template = viewTemplate(await readTemplateJson(this.options.homePath, null, `${builtinId}.json`));
    if (template.kind !== BUILTIN_VIEW_KINDS[builtinId]) throw new StarterTemplateError("invalid");
    return template;
  }
}

/** The owner's live view copied from a template, by the origin it records. */
export function liveCopy(db: BlackboardRepository["kysely"], ownerId: string, origin: string) {
  return db
    .selectFrom("blackboard_view")
    .select("id")
    .where("owner_id", "=", ownerId)
    .where("forked_from", "=", origin)
    .where("deleted_at", "is", null)
    .limit(1)
    .executeTakeFirst();
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505";
}

export async function ensureBuiltinView(
  repository: BlackboardRepository,
  ownerId: string,
  id: BuiltinViewId,
  template: ViewTemplate,
): Promise<{ viewId: string; created: boolean }> {
  try {
    return await repository.kysely.transaction().execute(async (tx) => {
      await repository.getOrCreateSpace(ownerId, tx);
      await tx.selectFrom("blackboard_space").select("owner_id").where("owner_id", "=", ownerId).forUpdate().executeTakeFirstOrThrow();
      const existing = await liveCopy(tx, ownerId, builtinOrigin(id));
      if (existing) return { viewId: existing.id, created: false };
      const { kind, name, ...spec } = template;
      const created = await repository.createView(ownerId, { kind, name, spec, createdBy: "owner", forkedFrom: builtinOrigin(id) }, tx);
      return { viewId: created.id, created: true };
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const winner = await liveCopy(repository.kysely, ownerId, builtinOrigin(id));
    if (!winner) throw error;
    return { viewId: winner.id, created: false };
  }
}
