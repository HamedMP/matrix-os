/**
 * Starter spaces (spec 2797 → Today's Matrix, rebuilt with views; Decisions →
 * Empty first board). Each starter is an OS-owned template in
 * `home/shell-templates/<id>/`: `space.json` (name, theme, composer, home) and
 * the home view it names. Template sync keeps that folder current; it never
 * writes `home/shell/`, which is owner data.
 *
 * Choosing a starter copies it into the owner's space in one transaction: the
 * view is created by the owner (revision 1, author `owner`) and the space's
 * home, theme and composer change with a new revision. A retried mutation id
 * changes nothing. The template is read fresh, bounded in size, and validated
 * like any owner write, because the owner can edit files in their home.
 */
import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import {
  BLACKBOARD_LIMITS,
  ComposerSettingsSchema,
  ThemeSchema,
  ViewKindSchema,
  type BlackboardView,
  type ComposerSettings,
  type Theme,
} from "@matrix-os/contracts/blackboard";
import { resolveWithinHome } from "../path-security.js";
import type { BlackboardRepository, SpaceResponse } from "./repository.js";
import { parseJson } from "./tables.js";

export const STARTER_IDS = ["desktop", "canvas", "daybook", "orbit"] as const;
export const StarterIdSchema = z.enum(STARTER_IDS);
export type StarterId = z.infer<typeof StarterIdSchema>;

const MAX_FILE_BYTES = BLACKBOARD_LIMITS.maxViewBytes + 4096;
const TEMPLATE_FOLDER = "shell-templates";
const ViewFileSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}\.json$/);

const StarterSpaceFileSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  summary: z.string().trim().min(1).max(120),
  theme: ThemeSchema,
  composer: ComposerSettingsSchema,
  home: ViewFileSchema,
});

/** A view as a template holds it: no id, which the copy assigns. */
export type ViewTemplate = Omit<BlackboardView, "id">;

export interface Starter {
  id: StarterId;
  name: string;
  summary: string;
  theme: Theme;
  composer: ComposerSettings;
  home: ViewTemplate;
}

export class StarterTemplateError extends Error {
  constructor(readonly reason: "missing" | "invalid") {
    super(`Starter template ${reason}`);
    this.name = "StarterTemplateError";
  }
}

function code(error: unknown): string | null {
  return typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : null;
}

/**
 * One bounded JSON file under `<home>/shell-templates`, at `folder/file` or
 * `file`. The folder must be the real folder, not a symlink out of the
 * templates, and the file must be a regular file under the view size cap.
 */
export async function readTemplateJson(homePath: string, folder: string | null, file: string): Promise<unknown> {
  const root = resolveWithinHome(homePath, TEMPLATE_FOLDER);
  if (!root) throw new StarterTemplateError("missing");
  try {
    const dir = folder ? join(root, folder) : root;
    const realRoot = await realpath(root);
    if ((await realpath(dir)) !== (folder ? join(realRoot, folder) : realRoot)) throw new StarterTemplateError("invalid");
    const path = join(dir, file);
    const stats = await lstat(path);
    if (!stats.isFile() || stats.size > MAX_FILE_BYTES) throw new StarterTemplateError("invalid");
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    if (error instanceof StarterTemplateError) throw error;
    if (error instanceof SyntaxError) throw new StarterTemplateError("invalid");
    if (code(error) === "ENOENT" || code(error) === "ENOTDIR") throw new StarterTemplateError("missing");
    throw error;
  }
}

/** A template's view: an object with a known kind. Full validation happens on write. */
export function viewTemplate(raw: unknown): ViewTemplate {
  const kind = ViewKindSchema.safeParse((raw as { kind?: unknown } | null)?.kind);
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !kind.success) throw new StarterTemplateError("invalid");
  return raw as ViewTemplate;
}

/** Reads starter templates from `<home>/shell-templates/<id>/`. */
export class StarterLibrary {
  private readonly homePath: string;

  constructor(options: { homePath: string }) {
    this.homePath = options.homePath;
  }

  async load(id: StarterId): Promise<Starter> {
    const starterId = StarterIdSchema.parse(id);
    const space = StarterSpaceFileSchema.safeParse(await readTemplateJson(this.homePath, starterId, "space.json"));
    if (!space.success) throw new StarterTemplateError("invalid");
    const home = viewTemplate(await readTemplateJson(this.homePath, starterId, space.data.home));
    const { name, summary, theme, composer } = space.data;
    return { id: starterId, name, summary, theme, composer, home };
  }
}

export interface StarterInstall {
  viewId: string;
  /** False when the mutation id was seen before and nothing changed. */
  created: boolean;
  space: SpaceResponse;
}

/**
 * Copies a starter into the owner's space: creates its home view and points
 * the space at it, with the starter's theme and composer, in one transaction
 * that holds the space row. Idempotent per mutation id.
 */
export function installStarter(repository: BlackboardRepository, ownerId: string, starter: Starter, input: { mutationId: string }): Promise<StarterInstall> {
  return repository.kysely.transaction().execute(async (tx) => {
    await repository.getOrCreateSpace(ownerId, tx);
    const row = await tx.selectFrom("blackboard_space").select(["recent_mutation_ids", "home_view_id"]).where("owner_id", "=", ownerId).forUpdate().executeTakeFirstOrThrow();
    const recent = parseJson<unknown>(row.recent_mutation_ids, []);
    if (Array.isArray(recent) && recent.includes(input.mutationId)) {
      const space = await repository.getOrCreateSpace(ownerId, tx);
      return { viewId: space.space.home ?? "", created: false, space };
    }
    const { kind, name, ...spec } = starter.home;
    const created = await repository.createView(ownerId, { kind, name, spec, createdBy: "owner", forkedFrom: `starter:${starter.id}` }, tx);
    const latest = await repository.getOrCreateSpace(ownerId, tx);
    const space = await repository.patchSpace(ownerId, {
      baseRevision: latest.revision,
      mutationId: input.mutationId,
      patch: { home: created.id, theme: starter.theme, composer: starter.composer },
    }, tx);
    return { viewId: created.id, created: true, space };
  });
}
