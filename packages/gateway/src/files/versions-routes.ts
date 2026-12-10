import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  FILES_JSON_MUTATION_BODY_LIMIT,
  FileVersionCommitSchema,
  FilesVersionRestoreRequestSchema,
  FilesVersionsQuerySchema,
  FilesTextSearchQuerySchema,
} from "@matrix-os/contracts";
import { OwnerFileMutationBusyError } from "../owner-file-mutations.js";
import { ProjectFenceError } from "../collaboration/project-fence.js";
import type { LegacyProjectPathAdmission } from "../collaboration/project-path-admission.js";
import { createFileVersions, FileVersionsError } from "./versions.js";
import { createTextSearch, TextSearchPathError } from "./text-search.js";

function errorResponse(c: Context, error: unknown): Response {
  if (error instanceof FileVersionsError) {
    if (error.code === "invalid_path") return c.json({ error: "Invalid path" }, 400);
    if (error.code === "not_found") return c.json({ error: "Version not found" }, 404);
    if (error.code === "no_history") return c.json({ error: "No versions yet" }, 404);
    if (error.code === "too_large") return c.json({ error: "This version is too large to read here" }, 413);
    return c.json({ error: "Versions are unavailable" }, 503);
  }
  if (error instanceof OwnerFileMutationBusyError) return c.json({ error: "File service unavailable" }, 503);
  console.error("[file-versions] Request failed:", error instanceof Error ? error.name : "UnknownError");
  return c.json({ error: "Versions are unavailable" }, 503);
}

export type ProjectWriteAdmit = (c: Context, paths: readonly string[], operation: () => Promise<Response>) => Promise<Response>;

/** The normal write route's project fence, for a restore (same refusals: 409 shared project, 503 unavailable). */
export function projectWriteAdmission(admission: LegacyProjectPathAdmission | undefined, ownerOf: (c: Context) => string): ProjectWriteAdmit | undefined {
  if (!admission) return undefined;
  return async (c, paths, operation) => {
    try {
      return await admission.withPaths({ ownerType: "personal", ownerId: ownerOf(c), paths, kind: "write" }, operation);
    } catch (error: unknown) {
      if (!(error instanceof ProjectFenceError)) throw error;
      if (["fenced", "scope_required", "conflict", "not_found"].includes(error.code)) return c.json({ error: "Use the shared project route" }, 409);
      return c.json({ error: "File service unavailable" }, 503);
    }
  };
}

/** `files.versions.list|read|restore` (spec 2787 B2, F-6). Gated by `studio_v2_ws9` (503 when off). */
export function registerFileVersionRoutes(app: Hono, deps: {
  homePath: string;
  /** Where text search looks (D9: the Files root, which is the account home when MATRIX_FILES_ROOT is set). */
  textSearchRoot?: string;
  enabled: () => boolean | Promise<boolean>;
  /**
   * The project write fence the normal write route uses: a restore inside a
   * shared or recovering project is refused the same way, and the fence is
   * held through the write and the commit.
   */
  admitWrite?: ProjectWriteAdmit;
}): void {
  const versions = createFileVersions(deps.homePath);
  const gate = async (c: Context) => (await deps.enabled()) ? null : c.json({ error: "unavailable" }, 503);

  app.get("/api/files/versions", async (c) => {
    const off = await gate(c);
    if (off) return off;
    const query = FilesVersionsQuerySchema.safeParse({ path: c.req.query("path") ?? "", ...(c.req.query("limit") ? { limit: c.req.query("limit") } : {}) });
    if (!query.success) return c.json({ error: "Invalid path" }, 400);
    try {
      return c.json(await versions.list(query.data.path, query.data.limit));
    } catch (error: unknown) {
      return errorResponse(c, error);
    }
  });

  const textSearch = createTextSearch(deps.textSearchRoot ?? deps.homePath);
  /** F-16 project text search (`files.search` mode text), bounded by time and matches. */
  app.get("/api/files/text-search", async (c) => {
    const off = await gate(c);
    if (off) return off;
    const query = FilesTextSearchQuerySchema.safeParse({
      q: c.req.query("q") ?? "",
      path: c.req.query("path") ?? "",
      ...(c.req.query("caseSensitive") ? { caseSensitive: c.req.query("caseSensitive") } : {}),
      ...(c.req.query("wholeWord") ? { wholeWord: c.req.query("wholeWord") } : {}),
      ...(c.req.query("regex") ? { regex: c.req.query("regex") } : {}),
    });
    if (!query.success) return c.json({ error: "Invalid search" }, 400);
    try {
      return c.json(await textSearch.search(query.data));
    } catch (error: unknown) {
      if (error instanceof TextSearchPathError) return c.json({ error: "Invalid path" }, 400);
      console.error("[text-search] Search failed:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "Search is unavailable" }, 503);
    }
  });

  app.get("/api/files/versions/:commit", async (c) => {
    const off = await gate(c);
    if (off) return off;
    const commit = FileVersionCommitSchema.safeParse(c.req.param("commit"));
    const path = c.req.query("path");
    if (!commit.success) return c.json({ error: "Invalid version" }, 400);
    if (!path) return c.json({ error: "Invalid path" }, 400);
    try {
      const content = await versions.read(path, commit.data);
      return c.body(new Uint8Array(content), 200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    } catch (error: unknown) {
      return errorResponse(c, error);
    }
  });

  app.post("/api/files/versions/restore", bodyLimit({ maxSize: FILES_JSON_MUTATION_BODY_LIMIT, onError: (c) => c.json({ error: "Request body too large" }, 413) }), async (c) => {
    const off = await gate(c);
    if (off) return off;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ error: "Invalid restore" }, 400);
      throw error;
    }
    const body = FilesVersionRestoreRequestSchema.safeParse(raw);
    if (!body.success) return c.json({ error: "Invalid restore" }, 400);
    try {
      // file-routes' middleware already holds the owner file-mutation lock for every POST under /api/files.
      const run = async () => {
        const restored = await versions.restore(body.data.path, body.data.commit);
        return c.json({ ok: true, commit: restored.commit });
      };
      return deps.admitWrite ? await deps.admitWrite(c, [body.data.path], run) : await run();
    } catch (error: unknown) {
      return errorResponse(c, error);
    }
  });
}
