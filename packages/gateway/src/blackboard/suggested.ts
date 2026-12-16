/**
 * Suggested apps (spec 2797 → Apps worth suggesting first): Notes, Tasks,
 * Inbox, Agent board and Money, each a gallery spec in the OS-owned
 * `home/shell-templates/suggested/<id>.json` built only from built-in blocks
 * and App OS operations. Template sync keeps that folder current; it never
 * writes `home/shell/`.
 *
 * Adding one copies the spec into the owner's space as their own view
 * (`forked_from = suggested:<id>`), validated like any owner write. One live
 * copy per owner and app: a second tap, or a retry, returns the same view. A
 * space with no home gets the app as its home, so the empty board opens it.
 * All of it happens in one transaction that holds the space row.
 */
import { z } from "zod/v4";
import type { BlackboardRepository } from "./repository.js";
import { liveCopy } from "./builtins.js";
import { readTemplateJson, viewTemplate, type ViewTemplate } from "./starters.js";

export const SUGGESTED_APP_IDS = ["notes", "tasks", "inbox", "agent-board", "money"] as const;
export const SuggestedAppIdSchema = z.enum(SUGGESTED_APP_IDS);
export type SuggestedAppId = z.infer<typeof SuggestedAppIdSchema>;

/** The origin recorded on the owner's copy of a suggested app. */
export const suggestedOrigin = (id: SuggestedAppId) => `suggested:${id}`;

const SUGGESTED_FOLDER = "suggested";

/** Reads a suggested app's gallery spec from `<home>/shell-templates/suggested/<id>.json`. */
export class SuggestedAppLibrary {
  constructor(private readonly options: { homePath: string }) {}

  async load(id: SuggestedAppId): Promise<ViewTemplate> {
    const appId = SuggestedAppIdSchema.parse(id);
    return viewTemplate(await readTemplateJson(this.options.homePath, SUGGESTED_FOLDER, `${appId}.json`));
  }
}

export interface SuggestedAppInstall {
  viewId: string;
  /** False when the owner already had this app's view. */
  created: boolean;
  /** True when the view is the space's home. */
  home: boolean;
  /** The space's new revision when this made the view home, else null. */
  spaceRevision: number | null;
}

export function addSuggestedApp(
  repository: BlackboardRepository,
  ownerId: string,
  id: SuggestedAppId,
  template: ViewTemplate,
  input: { mutationId: string },
): Promise<SuggestedAppInstall> {
  return repository.kysely.transaction().execute(async (tx) => {
    await repository.getOrCreateSpace(ownerId, tx);
    await tx.selectFrom("blackboard_space").select("owner_id").where("owner_id", "=", ownerId).forUpdate().executeTakeFirstOrThrow();
    const existing = await liveCopy(tx, ownerId, suggestedOrigin(id));
    let viewId = existing?.id ?? null;
    if (!viewId) {
      const { kind, name, ...spec } = template;
      viewId = (await repository.createView(ownerId, { kind, name, spec, createdBy: "owner", forkedFrom: suggestedOrigin(id) }, tx)).id;
    }
    const latest = await repository.getOrCreateSpace(ownerId, tx);
    if (latest.space.home !== null) return { viewId, created: !existing, home: latest.space.home === viewId, spaceRevision: null };
    const space = await repository.patchSpace(ownerId, { baseRevision: latest.revision, mutationId: input.mutationId, patch: { home: viewId } }, tx);
    return { viewId, created: !existing, home: true, spaceRevision: space.revision };
  });
}
