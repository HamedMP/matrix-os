import { randomBytes } from "node:crypto";
import {
  access,
  lstat,
  mkdir as mkdirAsync,
  readFile as readFileAsync,
  realpath,
  stat as statAsync,
  writeFile as writeFileAsync,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  FILES_JSON_MUTATION_BODY_LIMIT,
  FILES_TOUCH_BODY_LIMIT,
  FilesCopyRequestSchema,
  FilesDuplicateRequestSchema,
  FilesListQuerySchema,
  FilesMkdirRequestSchema,
  FilesRenameRequestSchema,
  FilesTouchRequestSchema,
  FilesTrashQuerySchema,
  PROJECT_SKILL_FILE_MAX_BYTES,
  ProjectAgentConfigFileSchema,
  ProjectIdSchema,
  decodeFilesListCursor,
  encodeFilesListCursor,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  isDeniedFileApiPath,
  isDeniedFileApiMutationPath,
  resolveExistingFileApiPath,
  resolveWithinHome,
  resolveWritableFileApiPath,
} from "../path-security.js";
import { OwnerPersonalityError } from "../bots/owner-personality.js";
import { writeOwnerSoulAtomic } from "../bots/owner-personality-write.js";
import { listDirectory } from "../files-tree.js";
import { getMissingFileFallback } from "../file-fallbacks.js";
import { withoutApprovals, type AppRemoval } from "../app-os/grant-store.js";
import { fileStat, fileMkdir, fileMkdirExclusive, fileRemoveNewFolder, fileTouch, fileRename, fileCopy, fileDuplicate } from "../file-ops.js";
import { createFileBlobRoutes } from "../file-blob-routes.js";
import { createFilePreviewRoutes } from "../file-preview-routes.js";
import type { FilePreviewService } from "../file-preview-service.js";
import type { RequestPrincipal } from "../request-principal.js";
import { fileSearch } from "../file-search.js";
import { CONDITIONAL_TRASH_MAX_BYTES, fileDelete, trashList, trashRestore, trashEmpty } from "../trash.js";
import { listProjects } from "../projects.js";
import { isNotModified } from "../security/document-isolation.js";
import {
  ProjectFenceError,
} from "../collaboration/project-fence.js";
import type { LegacyProjectPathAdmission } from "../collaboration/project-path-admission.js";
import { OwnerFileMutationBusyError, withOwnerFileMutation } from "../owner-file-mutations.js";
import { ChatExecutionRootError, type ChatExecutionRootResolver } from "../chat/execution-root.js";
import { withProjectLock } from "../state-ops.js";
import { isFsError, pinDirectory } from "../app-gallery/pinned-directory.js";
import { createProjectAgentConfigFile } from "../project-agent-context.js";
import { homeRelativePath, type FilesMovedListener } from "../files/files-moved.js";
import { prepareBrainFileMoves, type BrainFileMovesSource } from "../files/brain-file-moves.js";

const ProjectConfigTouchSchema = z.strictObject({
  path: z.string().min(1).max(4096),
  content: z.string().max(PROJECT_SKILL_FILE_MAX_BYTES).optional(),
  projectId: ProjectIdSchema,
  projectFile: ProjectAgentConfigFileSchema,
}).refine(({ content = "", projectFile }) => projectFile.endsWith("/SKILL.md")
  ? Buffer.byteLength(content, "utf8") <= PROJECT_SKILL_FILE_MAX_BYTES
  : content.length <= 8192, { path: ["content"] });

const TrashMoveSchema = z.object({
  path: z.string().min(1).max(4096).refine((path) => !path.includes("\0")),
  withUndo: z.boolean().optional(),
});
const ConditionalTrashSchema = z.strictObject({
  path: z.string().min(1).max(4096).refine((path) => !path.includes("\0")),
  expect: z.strictObject({
    size: z.number().int().min(0).max(CONDITIONAL_TRASH_MAX_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  key: z.uuid().optional(),
  recoverOnly: z.boolean().optional(),
}).refine((body) => !body.recoverOnly || body.key !== undefined);
const COMMITTED_TRASH_TTL_MS = 10 * 60_000;
const COMMITTED_TRASH_MAX = 512;
/** Sent by a relay copy or move on the writes it makes on the destination computer. */
export const FILE_TRANSFER_HEADER = "x-matrix-file-transfer";
const NewFolderPath =z.string().min(1).max(4096).refine((path) => !path.includes("\0"));
const NewFolderSchema = z.strictObject({ path: NewFolderPath });
const RemoveNewFolderSchema = z.strictObject({ path: NewFolderPath, identity: z.string().regex(/^\d{1,24}:\d{1,24}:\d{1,24}$/) });
const TrashRestoreSchema = z.object({
  trashPath: z.string().min(1).max(4096).refine((path) => !path.includes("\0")),
  entryId: z.uuid().optional(),
});

export interface FileRouteDeps {
  homePath: string;
  getOwnerId?: (c: Context) => string;
  getPrincipal?: (c: Context) => RequestPrincipal;
  filePreviewService?: FilePreviewService;
  projectPathAdmission?: LegacyProjectPathAdmission;
  projectExecutionRoots?: ChatExecutionRootResolver | null;
  appRemoval?: AppRemoval;
  /**
   * Told after a rename committed on disk (home-relative paths), so tags and Recent
   * files follow it. It must not throw; the rename has happened either way.
   */
  onMoved?: FilesMovedListener;
  brainFileMoves?: BrainFileMovesSource;
  /** Whether copy and move between computers are on; while it answers false the conditional trash refuses. */
  transfersEnabled?: () => Promise<boolean>;
}

export function registerFileRoutes(app: Hono, deps: FileRouteDeps): void {
  /** One sorted listing per paging client, by the snapshot id its cursors carry. Capped, and dropped 15 s after its last page. */
  const listingSnapshots = new Map<string, { at: number; path: string; ordered: NonNullable<Awaited<ReturnType<typeof listDirectory>>> }>();
  const { homePath } = deps;
  const removal = deps.appRemoval ?? withoutApprovals;
  const tooLarge = (c: Context) => c.json({ error: "Request body too large" }, 413);
  // `PUT /files/*` writes file content and keeps the 10 MiB limit; JSON mutations are small.
  const fileBodyLimit = bodyLimit({ maxSize: 10 * 1024 * 1024, onError: tooLarge });
  const jsonMutationLimit = bodyLimit({ maxSize: FILES_JSON_MUTATION_BODY_LIMIT, onError: tooLarge });
  const touchBodyLimit = bodyLimit({ maxSize: FILES_TOUCH_BODY_LIMIT + 8 * 1024, onError: tooLarge });

  // Hold the owner/home boundary before path resolution, admission, blob preflight or writes.
  // Project admission remains inside this lock. Reads and unrelated routes never acquire it.
  app.use("*", async (c, next) => {
    const path = c.req.path;
    const ownerFiles = path === "/api/files" || path.startsWith("/api/files/")
      || path === "/files" || path.startsWith("/files/");
    if (!ownerFiles || !["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method)) return next();
    try { await withOwnerFileMutation(homePath, next); }
    catch (error) {
      if (!(error instanceof OwnerFileMutationBusyError)) throw error;
      return c.json({ error: "File service unavailable" }, 503);
    }
  });

  if (deps.filePreviewService && deps.getPrincipal) {
    app.route("/api/file-previews", createFilePreviewRoutes({
      service: deps.filePreviewService,
      getPrincipal: deps.getPrincipal,
    }));
  }

  async function withProjectFileAdmission(
    c: Context,
    paths: readonly string[],
    operation: () => Promise<Response>,
    storedPaths = false,
  ): Promise<Response> {
    if (!deps.projectPathAdmission) return operation();
    if (!deps.getOwnerId) {
      return c.json({ error: "File service unavailable" }, 503);
    }
    try {
      const ownerId = deps.getOwnerId(c);
      const admit = storedPaths
        ? deps.projectPathAdmission.withStoredPaths.bind(deps.projectPathAdmission)
        : deps.projectPathAdmission.withPaths.bind(deps.projectPathAdmission);
      return await admit({
        ownerType: "personal",
        ownerId,
        paths,
        kind: "write",
      }, operation);
    } catch (err: unknown) {
      if (err instanceof ProjectFenceError) {
        if (["fenced", "scope_required", "conflict", "not_found"].includes(err.code)) {
          return c.json({ error: "Use the shared project route" }, 409);
        }
        return c.json({ error: "File service unavailable" }, 503);
      }
      console.error("[file-routes] Project admission failed:", err instanceof Error ? err.name : "UnknownError");
      return c.json({ error: "File service unavailable" }, 503);
    }
  }

  /**
   * A copy or move between computers marks the folders and files it writes here with
   * `x-matrix-file-transfer: 1`. While transfers are switched off those writes are refused,
   * so a transfer already running in a window stops writing at once; ordinary saves carry
   * no marker and are not affected. The marker only ever restricts the request that sends it.
   */
  const relayWritesOff = async (c: Context): Promise<boolean> =>
    c.req.header(FILE_TRANSFER_HEADER) === "1" && deps.transfersEnabled !== undefined && !(await deps.transfersEnabled());

  /** After a rename committed: path-keyed metadata follows. A failure here is logged and never fails the rename. */
  async function reportMoved(c: Context, from: string, to: string): Promise<void> {
    if (!deps.onMoved) return;
    try {
      const ownerId = deps.getPrincipal ? deps.getPrincipal(c).userId : deps.getOwnerId?.(c);
      const move = { from: homeRelativePath(homePath, from), to: homeRelativePath(homePath, to) };
      if (!ownerId || move.from === null || move.to === null) return;
      await deps.onMoved(ownerId, [{ from: move.from, to: move.to }]);
    } catch (error: unknown) {
      console.warn("[file-routes] Tags and recents didn't follow a rename:", error instanceof Error ? error.name : "UnknownError");
    }
  }

  async function touchProjectConfig(c: Context, body: z.infer<typeof ProjectConfigTouchSchema>): Promise<Response> {
    const roots = deps.projectExecutionRoots;
    if (!roots || !deps.getPrincipal) return c.json({ error: "File service unavailable" }, 503);
    const notFound = () => c.json({ error: "Project file not found" }, 404);
    try {
      const owner = { type: "personal" as const, ownerId: deps.getPrincipal(c).userId };
      const root = await roots.resolve(owner, { kind: "project", projectId: body.projectId });
      const projectSlug = root.projectSlug;
      if (!projectSlug) return notFound();
      const workspacePath = relative(await realpath(homePath), root.primaryWorkspaceRoot);
      if (!workspacePath || isAbsolute(workspacePath) || workspacePath === ".." || workspacePath.startsWith("../")
        || body.path !== `${workspacePath}/${body.projectFile}`) return notFound();
      return await withProjectLock(projectSlug, async () => {
        if (!resolveWritableFileApiPath(homePath, body.path)) return notFound();
        const directory = await pinDirectory(root.primaryWorkspaceRoot);
        try {
          const identity = await directory.identity();
          const current = await roots.revalidate(owner, root);
          if (current.primaryWorkspaceRoot !== root.primaryWorkspaceRoot) return notFound();
          const checked = await lstat(current.primaryWorkspaceRoot);
          if (!checked.isDirectory() || checked.dev !== identity.dev || checked.ino !== identity.ino) return notFound();
          await createProjectAgentConfigFile(directory, body.projectFile, body.content ?? "");
          return c.json({ ok: true, path: body.path });
        } finally {
          await directory.close();
        }
      });
    } catch (error: unknown) {
      if (error instanceof ChatExecutionRootError && error.code !== "validation_unavailable") return notFound();
      if (["ENOENT", "ENOTDIR", "ELOOP"].some(code => isFsError(error, code))) return notFound();
      if (isFsError(error, "EEXIST")) return c.json({ error: "File already exists" }, 409);
      console.warn("[project-config] File creation unavailable:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "File service unavailable" }, 503);
    }
  }

  app.get("/api/files/tree", async (c) => {
    const pathParam = c.req.query("path") ?? "";
    const result = await listDirectory(homePath, pathParam);
    if (!result) {
      return c.json({ error: "Invalid path" }, 400);
    }
    return c.json(result);
  });

  app.get("/api/files/list", async (c) => {
    const query = FilesListQuerySchema.safeParse({
      path: c.req.query("path") ?? "",
      ...(c.req.query("cursor") !== undefined ? { cursor: c.req.query("cursor") } : {}),
      ...(c.req.query("limit") !== undefined ? { limit: c.req.query("limit") } : {}),
    });
    if (!query.success) return c.json({ error: "Invalid list request" }, 400);
    const { path: pathParam, cursor, limit } = query.data;
    const pageSize = limit ?? 500;
    const now = Date.now();
    if (cursor !== undefined) {
      const position = decodeFilesListCursor(cursor, pathParam);
      if (position === null) return c.json({ error: "Invalid cursor" }, 400);
      // A cursor only ever continues the listing it was minted from. Once that is gone, an
      // offset into a fresh listing could skip or repeat entries, so the client starts over.
      const snapshot = listingSnapshots.get(position.snapshot);
      if (!snapshot || snapshot.path !== pathParam || now - snapshot.at >= LISTING_PAGE_TTL_MS) {
        listingSnapshots.delete(position.snapshot);
        return c.json({ error: "Listing changed" }, 409);
      }
      const entries = snapshot.ordered.slice(position.offset, position.offset + pageSize);
      const next = position.offset + entries.length;
      listingSnapshots.delete(position.snapshot);
      if (next >= snapshot.ordered.length) return c.json({ path: pathParam, entries, nextCursor: null });
      // Still paging: the snapshot lives another 15 s and moves to the young end of the cache.
      listingSnapshots.set(position.snapshot, { ...snapshot, at: now });
      return c.json({ path: pathParam, entries, nextCursor: encodeFilesListCursor(pathParam, next, position.snapshot) });
    }
    const result = await listDirectory(homePath, pathParam);
    if (!result) {
      return c.json({ error: "Invalid path" }, 400);
    }
    // Unpaged requests keep the original shape for clients that predate paging.
    if (limit === undefined) return c.json({ path: pathParam, entries: result });
    const ordered = [...result].sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
    if (ordered.length <= pageSize) return c.json({ path: pathParam, entries: ordered, nextCursor: null });
    // Later pages read this request's sorted listing (bounded, 15 s between pages), so a
    // 10,000-file folder is read once, and every client pages through its own snapshot.
    for (const [id, snapshot] of listingSnapshots) if (now - snapshot.at >= LISTING_PAGE_TTL_MS) listingSnapshots.delete(id);
    const id = randomBytes(8).toString("hex");
    listingSnapshots.set(id, { at: now, path: pathParam, ordered });
    while (listingSnapshots.size > LISTING_PAGE_CACHE_MAX) listingSnapshots.delete(listingSnapshots.keys().next().value as string);
    return c.json({ path: pathParam, entries: ordered.slice(0, pageSize), nextCursor: encodeFilesListCursor(pathParam, pageSize, id) });
  });

  app.get("/api/files/stat", async (c) => {
    const pathParam = c.req.query("path");
    if (!pathParam) return c.json({ error: "path required" }, 400);
    const result = await fileStat(homePath, pathParam);
    if (!result) return c.json({ error: "Not found" }, 404);
    return c.json(result);
  });

  app.get("/api/files/search", async (c) => {
    const q = c.req.query("q");
    if (!q) return c.json({ error: "q required" }, 400);
    if (q.length > 500) return c.json({ error: "q too long" }, 400);
    const rawLimit = c.req.query("limit");
    let limit: number | undefined;
    if (rawLimit) {
      limit = parseInt(rawLimit, 10);
      if (isNaN(limit) || limit < 1 || limit > 500) return c.json({ error: "limit must be 1-500" }, 400);
    }
    const result = await fileSearch(homePath, {
      q,
      path: c.req.query("path"),
      content: c.req.query("content") === "true",
      limit,
    });
    return c.json(result);
  });
  app.route("/api/files", createFileBlobRoutes({ homePath, withProjectFileAdmission, relayWritesOff }));

  app.post("/api/files/mkdir", jsonMutationLimit, async (c) => {
    const parsed = FilesMkdirRequestSchema.safeParse(await parseJson(c));
    if (!parsed.success) return c.json({ error: "Invalid path" }, 400);
    const body = parsed.data;
    return withProjectFileAdmission(c, [body.path], async () => {
      // Checked inside the mutation queue and the project admission, right before the folder is made.
      if (await relayWritesOff(c)) return c.json({ error: "File transfers are switched off" }, 503);
      const result = await fileMkdir(homePath, body.path);
      return c.json(result, result.ok ? 200 : 400);
    });
  });

  // New folder (D-20): exclusive create (409 when the name exists) that returns the folder's identity,
  // and its cancel, which removes that same folder only while it is empty (`removed: false` otherwise).
  app.post("/api/files/mkdir-exclusive", jsonMutationLimit, async (c) => {
    const parsed = NewFolderSchema.safeParse(await parseJson(c));
    if (!parsed.success) return c.json({ error: "Invalid path" }, 400);
    const { path } = parsed.data;
    return withProjectFileAdmission(c, [path], async () => {
      const result = await fileMkdirExclusive(homePath, path);
      return c.json(result, { status: toStatusCode(result.ok ? 200 : (result.status ?? 400)) });
    });
  });

  app.post("/api/files/rmdir-if-new", jsonMutationLimit, async (c) => {
    const parsed = RemoveNewFolderSchema.safeParse(await parseJson(c));
    if (!parsed.success) return c.json({ error: "Invalid request" }, 400);
    const { path, identity } = parsed.data;
    return withProjectFileAdmission(c, [path], async () => {
      const result = await fileRemoveNewFolder(homePath, path, identity);
      return c.json(result, { status: toStatusCode(result.ok ? 200 : (result.status ?? 400)) });
    });
  });

  app.post("/api/files/touch", touchBodyLimit, async (c) => {
    const raw = await parseJson<unknown>(c);
    if (typeof raw === "object" && raw !== null && ("projectId" in raw || "projectFile" in raw)) {
      const scoped = ProjectConfigTouchSchema.safeParse(raw);
      if (!scoped.success) return c.json({ error: "Invalid project file" }, 400);
      return withProjectFileAdmission(c, [scoped.data.path], () => touchProjectConfig(c, scoped.data));
    }
    const parsed = FilesTouchRequestSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "Invalid path" }, 400);
    const body = parsed.data;
    return withProjectFileAdmission(c, [body.path], async () => {
      const result = await fileTouch(homePath, body.path, body.content);
      return c.json(result, { status: toStatusCode(result.ok ? 200 : (result.status ?? 400)) });
    });
  });

  app.post("/api/files/duplicate", jsonMutationLimit, async (c) => {
    const parsed = FilesDuplicateRequestSchema.safeParse(await parseJson(c));
    if (!parsed.success) return c.json({ error: "Invalid path" }, 400);
    const body = parsed.data;
    return withProjectFileAdmission(c, [body.path], async () => {
      const result = await fileDuplicate(homePath, body.path);
      return c.json(result, { status: toStatusCode(result.ok ? 200 : (result.status ?? 400)) });
    });
  });

  app.post("/api/files/rename", jsonMutationLimit, async (c) => {
    const parsed = FilesRenameRequestSchema.safeParse(await parseJson(c));
    if (!parsed.success) return c.json({ error: "from and to required" }, 400);
    const body = parsed.data;
    return withProjectFileAdmission(c, [body.from, body.to], async () => {
      const prepare = deps.brainFileMoves && prepareBrainFileMoves(
        deps.brainFileMoves, deps.getPrincipal ? deps.getPrincipal(c).userId : deps.getOwnerId?.(c),
      );
      const result = await removal(resolve(homePath, body.from), () => fileRename(homePath, body.from, body.to, prepare), renamed => renamed.ok);
      if (result.ok) await reportMoved(c, body.from, body.to);
      return c.json(result, { status: toStatusCode(result.ok ? 200 : (result.status ?? 400)) });
    });
  });

  app.post("/api/files/copy", jsonMutationLimit, async (c) => {
    const parsed = FilesCopyRequestSchema.safeParse(await parseJson(c));
    if (!parsed.success) return c.json({ error: "from and to required" }, 400);
    const body = parsed.data;
    return withProjectFileAdmission(c, [body.from, body.to], async () => {
      const result = await fileCopy(homePath, body.from, body.to);
      return c.json(result, { status: toStatusCode(result.ok ? 200 : (result.status ?? 400)) });
    });
  });

  const readTrash = async (c: Context, fn: (result: Awaited<ReturnType<typeof trashList>>) => Promise<Response> | Response) => {
    try {
      return await fn(await trashList(homePath));
    } catch (error) {
      console.warn("[file-routes] Trash is unavailable:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "Trash is unavailable" }, 503);
    }
  };

  app.post("/api/files/delete", jsonMutationLimit, async (c) => {
    const body = TrashMoveSchema.safeParse(await parseJson(c));
    if (!body.success) return c.json({ error: "Invalid path" }, 400);
    const { path, withUndo } = body.data;
    return withProjectFileAdmission(c, [path], async () => {
      const result = await removal(resolve(homePath, path), () => fileDelete(homePath, path, { withUndo: withUndo === true }), trashed => trashed.ok);
      return c.json(result, { status: toStatusCode(result.ok ? 200 : (result.status ?? 400)) });
    });
  });

  // A relay move's removal step: trash this file only if it still holds the bytes that were
  // copied. Compared and trashed in one step under the same mutation queue and project
  // admission as the route above; 409 when the file is another revision. Always undoable.
  //
  // With `key` (one per file per move) a repeat answers the receipt of the trash that key
  // already committed, so a caller whose connection dropped after the commit still gets what
  // Undo needs. `recoverOnly` asks only that: it never trashes (404 when nothing was committed),
  // which is what a cancelled move sends. Receipts are remembered in memory for ten minutes,
  // 512 at most; after a gateway restart a repeat finds the file gone and answers 404.
  const committedTrashes = new Map<string, { at: number; path: string; sha256: string; result: Awaited<ReturnType<typeof fileDelete>> }>();
  app.post("/api/files/delete-if-unchanged", jsonMutationLimit, async (c) => {
    const body = ConditionalTrashSchema.safeParse(await parseJson(c));
    if (!body.success) return c.json({ error: "Invalid request" }, 400);
    // The transfer kill switch holds here too: a move already running in a window trashes nothing more.
    // (Asking for an already committed receipt trashes nothing, so it is answered either way.)
    const { path, expect, key, recoverOnly } = body.data;
    if (!recoverOnly && deps.transfersEnabled && !(await deps.transfersEnabled())) return c.json({ error: "File transfers are switched off" }, 503);
    return withProjectFileAdmission(c, [path], async () => {
      // This handler runs inside the home's mutation queue, so a repeat always sees the first request's outcome.
      const now = Date.now();
      for (const [id, entry] of committedTrashes) if (now - entry.at >= COMMITTED_TRASH_TTL_MS) committedTrashes.delete(id);
      const committed = key ? committedTrashes.get(key) : undefined;
      if (committed) {
        // The key names one request. With anything else it is not a repeat, and nothing is trashed under it.
        if (committed.path !== path || committed.sha256 !== expect.sha256) return c.json({ error: "Source changed" }, 409);
        return c.json(committed.result);
      }
      if (recoverOnly) return c.json({ error: "Not found" }, 404);
      const result = await fileDelete(homePath, path, { withUndo: true, expect });
      if (key && result.ok) {
        committedTrashes.set(key, { at: now, path, sha256: expect.sha256, result });
        while (committedTrashes.size > COMMITTED_TRASH_MAX) committedTrashes.delete(committedTrashes.keys().next().value as string);
      }
      return c.json(result, { status: toStatusCode(result.ok ? 200 : (result.status ?? 400)) });
    });
  });

  app.get("/api/files/trash", async (c): Promise<Response> => {
    const query = FilesTrashQuerySchema.safeParse(c.req.query("ext") === undefined ? {} : { ext: c.req.query("ext") });
    if (!query.success) return c.json({ error: "Invalid extension" }, 400);
    const ext = query.data.ext?.toLowerCase();
    return await readTrash(c, (result) => c.json(ext
      ? { entries: result.entries.filter((entry) => entry.type === "file" && entry.name.toLowerCase().endsWith(`.${ext}`)) }
      : result));
  });

  app.post("/api/files/trash/restore", jsonMutationLimit, async (c) => {
    const body = TrashRestoreSchema.safeParse(await parseJson(c));
    if (!body.success) return c.json({ error: "Invalid trash path" }, 400);
    const trashPath = body.data.trashPath.replace(/^\/+/, "");
    return readTrash(c, (result) => {
      const entry = result.entries.find((candidate) => candidate.trashPath === trashPath);
      if (!entry) return c.json({ error: "Not found in trash" }, 404);
      return withProjectFileAdmission(c, [entry.originalPath], async () => {
        const restored = await trashRestore(homePath, trashPath, body.data.entryId);
        return c.json(restored, { status: toStatusCode(restored.ok ? 200 : (restored.status ?? 400)) });
      }, true);
    });
  });

  app.post("/api/files/trash/empty", jsonMutationLimit, (c) => readTrash(c, (result) =>
    withProjectFileAdmission(c, result.entries.map((entry) => entry.originalPath), async () => {
      const emptied = await trashEmpty(homePath);
      return c.json(emptied, { status: emptied.ok ? 200 : 503 });
    }, true)));

  app.get("/api/projects", async (c) => {
    const rootParam = (c.req.query("root") ?? "projects").trim();
    const result = await listProjects(homePath, rootParam);
    if (!result.ok) return c.json({ error: result.error }, result.status as ContentfulStatusCode);
    return c.json({ root: result.root, projects: result.projects });
  });

  app.on("HEAD", "/files/*", async (c) => {
    const filePath = c.req.path.replace("/files/", "");
    const fullPath = await resolveServedFilePath(homePath, filePath);
    if (!fullPath) return c.text("Forbidden", 403);
    const info = await statIfExists(fullPath);
    if (!info) {
      const fallback = getMissingFileFallback(filePath);
      if (fallback) return c.body(null, 200, { "content-type": fallback.contentType });
      return c.text("Not found", 404);
    }
    if (info.isDirectory()) return c.text("Is a directory", 400);
    return c.body(null, 200);
  });

  app.get("/files/*", async (c) => {
    const filePath = c.req.path.replace("/files/", "");
    const fullPath = await resolveServedFilePath(homePath, filePath);

    if (!fullPath) {
      return c.text("Forbidden", 403);
    }

    const info = await statIfExists(fullPath);
    if (!info) {
      const fallback = getMissingFileFallback(filePath);
      if (fallback) return c.body(fallback.body, 200, { "content-type": fallback.contentType });
      return c.text("Not found", 404);
    }

    if (info.isDirectory()) {
      return c.text("Is a directory", 400);
    }

    const ext = filePath.split(".").pop() ?? "";

    const textMimeTypes: Record<string, string> = {
      html: "text/html",
      json: "application/json",
      js: "application/javascript",
      css: "text/css",
      md: "text/markdown",
      txt: "text/plain",
    };

    const imageMimeTypes: Record<string, string> = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      webp: "image/webp",
      svg: "image/svg+xml",
    };

    if (imageMimeTypes[ext]) {
      const etag = `"${info.mtimeMs.toString(36)}-${info.size.toString(36)}"`;
      if (isNotModified(c, imageMimeTypes[ext], etag)) {
        return c.body(null, 304);
      }
      const buffer = await readFileAsync(fullPath);
      return c.body(buffer, 200, {
        "Content-Type": imageMimeTypes[ext],
        "Cache-Control": "public, max-age=86400, immutable",
        "CDN-Cache-Control": "public, max-age=86400",
        "ETag": etag,
      });
    }

    const content = await readFileAsync(fullPath, "utf-8");
    return c.body(content, 200, {
      "Content-Type": textMimeTypes[ext] ?? "text/plain",
    });
  });

  app.put("/files/*", fileBodyLimit, async (c) => {
    const filePath = c.req.path.replace("/files/", "");
    const fullPath = resolveWritableFileApiPath(homePath, filePath);
    if (!fullPath || isDeniedFileApiMutationPath(homePath, filePath)) return c.text("Invalid path", 403);
    return withProjectFileAdmission(c, [filePath], async () => {
      const content = await c.req.text();
      if (fullPath === resolveWithinHome(homePath, "system/soul.md")) {
        try { await writeOwnerSoulAtomic(homePath, content); }
        catch (error: unknown) {
          if (error instanceof OwnerPersonalityError && error.code === "too_large") {
            return c.json({ error: "Personality exceeds the 16 KiB UTF-8 limit" }, 413);
          }
          if (error instanceof OwnerPersonalityError && error.code === "invalid_text") {
            return c.json({ error: "Personality contains unsupported control characters" }, 400);
          }
          console.warn("[files] SOUL save failed:", error instanceof Error ? error.name : "UnknownError");
          return c.json({ error: "Unable to save personality" }, 500);
        }
      } else {
        const dir = dirname(fullPath);
        await mkdirAsync(dir, { recursive: true });
        await writeFileAsync(fullPath, content, "utf-8");
      }
      return c.json({ ok: true });
    });
  });
}

async function parseJson<T>(c: Parameters<MiddlewareHandler>[0]): Promise<T | null> {
  try {
    return await c.req.json<T>();
  } catch (err: unknown) {
    if (err instanceof SyntaxError) {
      return null;
    }
    console.error("[gateway] Unexpected request JSON parse failure:", err);
    throw err;
  }
}

const LISTING_PAGE_TTL_MS = 15_000;
const LISTING_PAGE_CACHE_MAX = 16;

function isMissingFileError(error: unknown): boolean {
  return isFsError(error, "ENOENT") || isFsError(error, "ENOTDIR");
}

async function statIfExists(path: string): Promise<Awaited<ReturnType<typeof statAsync>> | null> {
  try {
    return await statAsync(path);
  } catch (error: unknown) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error: unknown) {
    if (isMissingFileError(error)) return false;
    throw error;
  }
}

async function resolveServedFilePath(homePath: string, filePath: string): Promise<string | null> {
  const lexicalPath = resolveWithinHome(homePath, filePath);
  if (!lexicalPath || isDeniedFileApiPath(homePath, filePath)) {
    return null;
  }

  if (await pathExists(lexicalPath)) {
    return resolveExistingFileApiPath(homePath, filePath);
  }

  if (!filePath.endsWith("/manifest.json")) {
    return lexicalPath;
  }

  const dirPath = dirname(lexicalPath);
  const fallbackCandidates = [join(dirPath, "module.json"), join(dirPath, "matrix.json")];
  for (const candidate of fallbackCandidates) {
    if (await pathExists(candidate)) {
      const relativeCandidate = relative(homePath, candidate);
      return resolveExistingFileApiPath(homePath, relativeCandidate);
    }
  }

  return lexicalPath;
}

function toStatusCode(status: number): ContentfulStatusCode {
  return status as ContentfulStatusCode;
}
