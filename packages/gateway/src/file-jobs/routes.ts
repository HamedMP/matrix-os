import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod/v4";
import {
  FILE_JOBS_PER_OWNER,
  FILES_JSON_MUTATION_BODY_LIMIT,
  FilesBatchRenameRequestSchema,
  FilesCompressRequestSchema,
  FilesExtractRequestSchema,
} from "@matrix-os/contracts";
import { compressFiles, extractArchive, FileJobError } from "./archive.js";
import { batchRename } from "./batch-rename.js";
import type { ProjectWriteAdmit } from "../files/versions-routes.js";
import { homeRelativePath, type FilesMovedListener } from "../files/files-moved.js";
import { prepareBrainFileMoves, type BrainFileMovesSource } from "../files/brain-file-moves.js";

const parentOf = (path: string) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
const joinRel = (folder: string, name: string) => folder ? `${folder}/${name}` : name;

const MESSAGES: Record<FileJobError["code"], { status: 400 | 404 | 409 | 413 | 422 | 429 | 503; error: string }> = {
  invalid_path: { status: 400, error: "Invalid path" },
  not_found: { status: 404, error: "Not found" },
  conflict: { status: 409, error: "A file with that name already exists" },
  brain_tracked: { status: 409, error: "Use Rename for tracked Brain content" },
  too_large: { status: 413, error: "Too large for this action" },
  unsafe_archive: { status: 422, error: "This archive isn't safe to extract" },
  busy: { status: 429, error: "Another job is still running" },
  unavailable: { status: 503, error: "File jobs are unavailable" },
};

/**
 * `files.jobs.compress|extract|batchRename` (spec 2787 B3, F-11). Gated by
 * `studio_v2_ws9` (503 when off); at most four jobs per owner at once.
 * `file-routes` already holds the owner file-mutation lock for POSTs under `/api/files`.
 */
export function registerFileJobRoutes(app: Hono, deps: {
  homePath: string;
  enabled: () => boolean | Promise<boolean>;
  ownerOf: (c: Context) => string;
  /** The project write fence the write routes use: jobs inside a shared or recovering project are refused the same way. */
  admitWrite?: ProjectWriteAdmit;
  /** Product analytics: `ws9_file_job {kind, outcome}` (enums only, no paths). */
  onJob?: (kind: "compress" | "extract" | "batch_rename", outcome: "ok" | FileJobError["code"]) => void;
  /** Told once a batch rename committed (all its moves together), so tags and Recent files follow. A failure is logged; the rename stands. */
  onMoved?: FilesMovedListener;
  brainFileMoves?: BrainFileMovesSource;
}): void {
  const running = new Map<string, number>();
  const limit = bodyLimit({ maxSize: FILES_JSON_MUTATION_BODY_LIMIT, onError: (c) => c.json({ error: "Request body too large" }, 413) });

  async function job<T>(
    c: Context,
    kind: "compress" | "extract" | "batch_rename",
    schema: z.ZodType<T>,
    writes: (body: T) => string[],
    run: (body: T, ownerId: string) => Promise<Record<string, unknown>>,
  ): Promise<Response> {
    if (!(await deps.enabled())) return c.json({ error: "unavailable" }, 503);
    let ownerId: string;
    try {
      ownerId = deps.ownerOf(c);
    } catch (error: unknown) {
      console.warn("[file-jobs] Principal rejected:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "Unauthorized" }, 401);
    }
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ error: "Invalid request" }, 400);
      throw error;
    }
    const body = schema.safeParse(raw);
    if (!body.success) return c.json({ error: "Invalid request" }, 400);
    const count = running.get(ownerId) ?? 0;
    if (count >= FILE_JOBS_PER_OWNER) return c.json({ error: MESSAGES.busy.error }, 429);
    running.set(ownerId, count + 1);
    try {
      const work = async () => {
        const result = await run(body.data, ownerId);
        deps.onJob?.(kind, "ok");
        return c.json({ ok: true, ...result });
      };
      // The fence is held through the whole job, like the write routes hold it through a write.
      return deps.admitWrite ? await deps.admitWrite(c, writes(body.data), work) : await work();
    } catch (error: unknown) {
      deps.onJob?.(kind, error instanceof FileJobError ? error.code : "unavailable");
      if (error instanceof FileJobError) {
        const mapped = MESSAGES[error.code];
        return c.json({ error: mapped.error }, mapped.status);
      }
      console.error("[file-jobs] Job failed:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: MESSAGES.unavailable.error }, 503);
    } finally {
      const left = (running.get(ownerId) ?? 1) - 1;
      if (left <= 0) running.delete(ownerId);
      else running.set(ownerId, left);
    }
  }

  app.post("/api/files/jobs/compress", limit, (c) => job(c, "compress", FilesCompressRequestSchema, (body) => body.paths.map(parentOf), async (body) => ({ path: await compressFiles(deps.homePath, body.paths) })));
  app.post("/api/files/jobs/extract", limit, (c) => job(c, "extract", FilesExtractRequestSchema, (body) => [parentOf(body.path)], async (body) => ({ path: await extractArchive(deps.homePath, body.path) })));
  app.post("/api/files/jobs/batch-rename", limit, (c) => job(c, "batch_rename", FilesBatchRenameRequestSchema, (body) => body.renames.flatMap(({ from, to }) => [joinRel(body.folder, from), joinRel(body.folder, to)]), async (body, ownerId) => {
    const prepare = deps.brainFileMoves && prepareBrainFileMoves(deps.brainFileMoves, ownerId);
    const renamed = await batchRename(deps.homePath, body.folder, body.renames, undefined, prepare);
    await reportMoved(c, body.folder, body.renames);
    return { renamed };
  }));

  async function reportMoved(c: Context, folder: string, renames: ReadonlyArray<{ from: string; to: string }>): Promise<void> {
    if (!deps.onMoved) return;
    try {
      const moves = renames.flatMap(({ from, to }) => {
        const move = { from: homeRelativePath(deps.homePath, joinRel(folder, from)), to: homeRelativePath(deps.homePath, joinRel(folder, to)) };
        return move.from !== null && move.to !== null ? [{ from: move.from, to: move.to }] : [];
      });
      await deps.onMoved(deps.ownerOf(c), moves);
    } catch (error: unknown) {
      console.warn("[file-jobs] Tags and recents didn't follow a batch rename:", error instanceof Error ? error.name : "UnknownError");
    }
  }
}
