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
  hasFilesRootExclusions,
  isDeniedFileApiPath,
  isDeniedFileApiMutationPath,
  isExcludedFilesPath,
  resolveExistingFileApiPath,
  resolveWithinHome,
  resolveWritableFileApiPath,
} from "../path-security.js";
import { OwnerPersonalityError } from "../bots/owner-personality.js";
import { writeOwnerSoulAtomic } from "../bots/owner-personality-write.js";
import { listDirectory } from "../files-tree.js";
import { registerStudioFolderListingRoute } from "../files/studio-folder-listing-route.js";
import { getMissingFileFallback } from "../file-fallbacks.js";
import { fileStat, fileMkdir, fileTouch, fileRename, fileCopy, fileDuplicate } from "../file-ops.js";
import { withoutApprovals, type AppRemoval } from "../app-os/grant-store.js";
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
import { ownerFileServedPolicy, storeQuarantinedFileResponse, storeServedFilePolicy } from "../store/served-content.js";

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
});
const TrashRestoreSchema = z.object({
  trashPath: z.string().min(1).max(4096).refine((path) => !path.includes("\0")),
  entryId: z.uuid().optional(),
});

export interface FileRouteDeps {
  /** The Files root (D9: This computer's home when MATRIX_FILES_ROOT is set, else MATRIX_HOME). */
  homePath: string;
  /**
   * Where Files keeps its own state (MATRIX_HOME). When it isn't the Files root, Trash, versions, tags, recents,
   * jobs and search refuse (503) until they keep their state there, so nothing is written into the user's home.
   */
  stateHome?: string;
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
  /** Whether copy and move between computers are on; while it answers false the conditional trash refuses. */
  transfersEnabled?: () => Promise<boolean>;
}

const PATH_FIELDS = ["path", "from", "to", "dir", "folder", "destination", "target"] as const;

/**
 * Routes that keep Files' own state next to the files, or read past the exclusions (Part B moves the state to
 * MATRIX_HOME). Tags and recents live in Postgres, and name search skips excluded paths, so they stay on.
 * Versions are the Matrix home's git history and stay off for an account home.
 */
const STATE_ROUTES = ["/api/files/versions"] as const;
const isStateRoute = (route: string) => STATE_ROUTES.some((prefix) => route === prefix || route.startsWith(`${prefix}/`));
const MAX_PATH_FIELD_ITEMS = 1_000;

/** The path-like strings in a small JSON body (top level and `paths`/`items` arrays), for the D9 excluded answer. */
async function jsonPathFields(request: Request, maxBytes: number): Promise<string[]> {
  // Only a body that declares its size within the limit is read here (review P2): a chunked body is never buffered
  // for this check. The route's own bodyLimit answers it, and its path checks still deny excluded paths.
  const declared = Number(request.headers.get("content-length"));
  if (!Number.isFinite(declared) || declared <= 0 || declared > maxBytes) return [];
  let text: string;
  try { text = await request.text(); } catch (error: unknown) {
    console.warn("[file-routes] body unreadable for the excluded check:", error instanceof Error ? error.name : "UnknownError");
    return [];
  }
  if (text.length > maxBytes) return [];
  let body: unknown;
  try { body = JSON.parse(text); } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    return [];
  }
  if (!body || typeof body !== "object") return [];
  const record = body as Record<string, unknown>;
  const found: string[] = [];
  for (const key of PATH_FIELDS) if (typeof record[key] === "string") found.push(record[key] as string);
  for (const key of ["paths", "items"]) {
    const list = record[key];
    if (!Array.isArray(list)) continue;
    for (const item of list.slice(0, MAX_PATH_FIELD_ITEMS)) {
      if (typeof item === "string") found.push(item);
      else if (item && typeof item === "object") for (const field of PATH_FIELDS) {
        const value = (item as Record<string, unknown>)[field];
        if (typeof value === "string") found.push(value);
      }
    }
  }
  return found;
}

export function registerFileRoutes(app: Hono, deps: FileRouteDeps): void {
  registerStudioFolderListingRoute(app, deps.homePath);
  /** One sorted listing per paging client, by the snapshot id its cursors carry. Capped, and dropped 15 s after its last page. */
  const listingSnapshots = new Map<string, { at: number; path: string; ordered: NonNullable<Awaited<ReturnType<typeof listDirectory>>> }>();
  const { homePath } = deps;
  const removal = deps.appRemoval ?? withoutApprovals;
  const tooLarge = (c: Context) => c.json({ error: "Request body too large" }, 413);
  // `PUT /files/*` writes file content and keeps the 10 MiB limit; JSON mutations are small.
  const fileBodyLimit = bodyLimit({ maxSize: 10 * 1024 * 1024, onError: tooLarge });
  const jsonMutationLimit = bodyLimit({ maxSize: FILES_JSON_MUTATION_BODY_LIMIT, onError: tooLarge });
  const touchBodyLimit = bodyLimit({ maxSize: FILES_TOUCH_BODY_LIMIT + 8 * 1024, onError: tooLarge });

  // D9 Part A fails closed: with the Files root apart from MATRIX_HOME, state features refuse instead of writing
  // Trash, versions or indexes into the user's home (or searching past the exclusions).
  const separateState = deps.stateHome !== undefined && resolve(deps.stateHome) !== resolve(homePath);
  // D9 B3: an account-home root keeps its Trash in MATRIX_HOME, never ~/.trash.
  const trashHome = separateState ? join(deps.stateHome!, "system", "files-trash", "account-home") : homePath;
  if (separateState) {
    app.use("*", async (c, next) => {
      if (!isStateRoute(c.req.path)) return next();
      return c.json({ error: "Not available for this computer's files yet", code: "state_unavailable" }, 503);
    });
  }

  // D9: a path This computer's Files root leaves out answers as excluded, never as missing (t1jb). Only roots with
  // exclusions inspect the request; the JSON copy is read up to the mutation body limit (larger bodies are refused
  // by each route's own limit, and the path checks inside every route still deny excluded paths).
  app.use("*", async (c, next) => {
    const route = c.req.path;
    const raw = route.startsWith("/files/") ? route.slice("/files/".length) : null;
    if ((!route.startsWith("/api/files/") && raw === null) || !hasFilesRootExclusions(homePath)) return next();
    const candidates: string[] = [];
    if (raw !== null) {
      try { candidates.push(decodeURIComponent(raw)); } catch (error: unknown) {
        if (!(error instanceof URIError)) throw error;
        return next();
      }
    }
    for (const key of ["path", "dir", "folder", "from", "to"]) {
      const value = c.req.query(key);
      if (value) candidates.push(value);
    }
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && (c.req.header("content-type") ?? "").includes("application/json")) {
      candidates.push(...await jsonPathFields(c.req.raw.clone(), FILES_JSON_MUTATION_BODY_LIMIT));
    }
    if (candidates.some((candidate) => isExcludedFilesPath(homePath, candidate))) {
      c.header("X-Files-Excluded", "1");
      return c.json({ error: "Files doesn't show this folder", code: "excluded" }, 403);
    }
    return next();
  });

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
  app.route("/api/files", createFileBlobRoutes({ homePath, withProjectFileAdmission }));

  app.post("/api/files/mkdir", jsonMutationLimit, async (c) => {
    const parsed = FilesMkdirRequestSchema.safeParse(await parseJson(c));
    if (!parsed.success) return c.json({ error: "Invalid path" }, 400);
    const body = parsed.data;
    return withProjectFileAdmission(c, [body.path], async () => {
      const result = await fileMkdir(homePath, body.path);
      return c.json(result, result.ok ? 200 : 400);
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
      const result = await removal(resolve(homePath, body.from), () => fileRename(homePath, body.from, body.to), renamed => renamed.ok);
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
      return await fn(await trashList(homePath, trashHome));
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
      const result = await removal(resolve(homePath, path), () => fileDelete(homePath, path, { withUndo: withUndo === true, trashHome }), trashed => trashed.ok);
      return c.json(result, { status: toStatusCode(result.ok ? 200 : (result.status ?? 400)) });
    });
  });

  // A relay move's removal step: trash this file only if it still holds the bytes that were
  // copied. Compared and trashed in one step under the same mutation queue and project
  // admission as the route above; 409 when the file is another revision. Always undoable.
  app.post("/api/files/delete-if-unchanged", jsonMutationLimit, async (c) => {
    const body = ConditionalTrashSchema.safeParse(await parseJson(c));
    if (!body.success) return c.json({ error: "Invalid request" }, 400);
    // The transfer kill switch holds here too: a move already running in a window trashes nothing more.
    if (deps.transfersEnabled && !(await deps.transfersEnabled())) return c.json({ error: "File transfers are switched off" }, 503);
    const { path, expect } = body.data;
    return withProjectFileAdmission(c, [path], async () => {
      const result = await fileDelete(homePath, path, { withUndo: true, expect, trashHome });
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
        const restored = await trashRestore(homePath, trashPath, body.data.entryId, trashHome);
        return c.json(restored, { status: toStatusCode(restored.ok ? 200 : (restored.status ?? 400)) });
      }, true);
    });
  });

  app.post("/api/files/trash/empty", jsonMutationLimit, (c) => readTrash(c, (result) =>
    withProjectFileAdmission(c, result.entries.map((entry) => entry.originalPath), async () => {
      const emptied = await trashEmpty(homePath, trashHome);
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
    if ((await storeServedFilePolicy(homePath, fullPath))?.blocked) return storeQuarantinedFileResponse();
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

    // Markup is inert here for every request, and Matrix Store code is refused when quarantined.
    // The owner's own page is marked as such: the shell reads a legacy file app's text from this
    // route and runs it in its sandboxed srcdoc app frame.
    const served = await ownerFileServedPolicy(homePath, fullPath, imageMimeTypes[ext] ?? textMimeTypes[ext] ?? "text/plain", { ownerPage: true });
    if (served?.blocked) return storeQuarantinedFileResponse();
    const inert = served?.headers ?? {};
    // Store code sets its own cache policy (never stored): none of the route's cache headers join it.
    if (inert["Cache-Control"]) return c.body(await readFileAsync(fullPath), 200, inert);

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
        ...inert,
      });
    }

    return c.body(await readFileAsync(fullPath), 200, {
      "Content-Type": textMimeTypes[ext] ?? "text/plain",
      ...inert,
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
