import {
  FilesListPageSchema, FilesRecentsResponseSchema, FilesSearchResultSchema, FilesTagsResponseSchema, FilesTrashListResponseSchema,
  type FileEntry, type FileTag,
} from "@matrix-os/contracts/files-api";
import {
  OFFICE_HOME_BASE_PATH, OFFICE_HOME_ROUTES, OfficeHomeItemReplySchema, OfficeHomeListResponseSchema,
  type OfficeHomeListResponse, type OfficeHomeView, type OfficeSource,
} from "@matrix-os/contracts/office-home";
import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";
import type { OfficeApp } from "./model";

/**
 * The computer's file and Office-home REST routes (gateway `/api/files/*`, `/api/office/home/*`).
 * The SDK has no `files.*` operations yet, so this calls the same-origin gateway with the
 * client's bearer and validates every reply with the shared contracts. Errors carry only a
 * status; callers show a generic message.
 */
export class FilesApiError extends Error {
  constructor(readonly status: number) {
    super(status === 0 ? "File service unreachable" : `File service answered ${status}`);
    this.name = "FilesApiError";
  }
}

const TIMEOUT_MS = 10_000;
const MAX_PREVIEW_BYTES = 64 * 1024;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

async function request(path: string, init: RequestInit = {}, timeout = TIMEOUT_MS): Promise<Response> {
  const token = await currentBearer();
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
      signal: init.signal ?? AbortSignal.timeout(timeout),
    });
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    console.warn("[files] request failed", path.split("?")[0], error instanceof Error ? error.name : "UnknownError");
    throw new FilesApiError(0);
  }
  if (!response.ok) throw new FilesApiError(response.status);
  return response;
}

async function json<S extends z.ZodType>(schema: S, path: string, init?: RequestInit): Promise<z.output<S>> {
  const response = await request(path, init);
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) {
    console.warn("[files] unexpected reply", path.split("?")[0]);
    throw new FilesApiError(502);
  }
  return parsed.data;
}

const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const q = (params: Record<string, string | number | undefined>) =>
  new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])).toString();

/** `/files/<path>` with each segment encoded. */
export function rawFileUrl(path: string): string {
  return `/files/${path.split("/").map(encodeURIComponent).join("/")}`;
}

const MutationSchema = z.object({ ok: z.boolean().optional() }).passthrough();
const StatSchema = z.object({ name: z.string(), path: z.string(), type: z.enum(["file", "directory"]), size: z.number().optional(), modified: z.string().optional(), mime: z.string().optional() });
const ProjectsSchema = z.object({ projects: z.array(z.object({ name: z.string(), path: z.string().optional(), slug: z.string().optional() }).passthrough()).max(500) });

export const filesApi = {
  /** One folder, first 500 entries (folders over that page through `nextCursor`). */
  async list(path: string, signal?: AbortSignal): Promise<{ entries: FileEntry[]; more: boolean }> {
    const page = await json(FilesListPageSchema, `/api/files/list?${q({ path, limit: 500 })}`, signal ? { signal } : undefined);
    return { entries: page.entries, more: Boolean(page.nextCursor) };
  },
  stat: (path: string) => json(StatSchema, `/api/files/stat?${q({ path })}`),
  search: (query: string, signal?: AbortSignal) =>
    json(FilesSearchResultSchema, `/api/files/search?${q({ q: query.slice(0, 500), limit: 100 })}`, signal ? { signal } : undefined),
  recents: () => json(FilesRecentsResponseSchema, "/api/files/recents"),
  markRecent: (path: string) => json(MutationSchema, "/api/files/recents", post({ path })),
  tags: (query: { dir: string } | { tag: FileTag }) => json(FilesTagsResponseSchema, `/api/files/tags?${q(query)}`),
  setTag: (path: string, tag: FileTag, on: boolean) => json(MutationSchema, "/api/files/tags", post({ path, tag, on })),
  trash: () => json(FilesTrashListResponseSchema, "/api/files/trash"),
  restore: (trashPath: string, entryId?: string) => json(MutationSchema, "/api/files/trash/restore", post({ trashPath, ...(entryId ? { entryId } : {}) })),
  emptyTrash: () => json(MutationSchema, "/api/files/trash/empty", post({})),
  mkdir: (path: string) => json(MutationSchema, "/api/files/mkdir", post({ path })),
  touch: (path: string, content = "") => json(MutationSchema, "/api/files/touch", post({ path, content })),
  rename: (from: string, to: string) => json(MutationSchema, "/api/files/rename", post({ from, to })),
  duplicate: (path: string) => json(MutationSchema, "/api/files/duplicate", post({ path })),
  remove: (path: string) => json(MutationSchema, "/api/files/delete", post({ path, withUndo: true })),
  projects: () => json(ProjectsSchema, "/api/projects"),

  /** The first 64 KB of a text file. */
  async readText(path: string, signal?: AbortSignal): Promise<{ text: string; truncated: boolean }> {
    const response = await request(rawFileUrl(path), { headers: { range: `bytes=0-${MAX_PREVIEW_BYTES - 1}` }, ...(signal ? { signal } : {}) });
    const buffer = await response.arrayBuffer();
    const truncated = buffer.byteLength >= MAX_PREVIEW_BYTES || response.status === 206;
    return { text: new TextDecoder().decode(buffer.slice(0, MAX_PREVIEW_BYTES)), truncated };
  },

  /** An object URL for an image or PDF (the route needs the bearer, so `<img src>` cannot load it). Revoke it. */
  async imageUrl(path: string, signal?: AbortSignal): Promise<string> {
    const response = await request(rawFileUrl(path), signal ? { signal } : {}, 30_000);
    const length = Number(response.headers.get("content-length") ?? 0);
    if (length > MAX_IMAGE_BYTES) throw new FilesApiError(413);
    const blob = await response.blob();
    if (blob.size > MAX_IMAGE_BYTES) throw new FilesApiError(413);
    return URL.createObjectURL(blob);
  },
};

const office = (route: string) => `${OFFICE_HOME_BASE_PATH}${route}`;

export const officeApi = {
  list: (app: OfficeApp, view: OfficeHomeView, source?: OfficeSource): Promise<OfficeHomeListResponse> =>
    json(OfficeHomeListResponseSchema, office(OFFICE_HOME_ROUTES.list), post({ app, view, limit: 24, ...(source ? { source } : {}) })),
  touch: (app: OfficeApp, path: string) => json(OfficeHomeItemReplySchema, office(OFFICE_HOME_ROUTES.touch), post({ app, path, source: "matrix_home" })),
  pin: (app: OfficeApp, id: string, pinned: boolean, baseRevision: number) =>
    json(OfficeHomeItemReplySchema, office(OFFICE_HOME_ROUTES.pin), post({ app, id, pinned, baseRevision })),
  remove: (app: OfficeApp, id: string, baseRevision: number) =>
    json(z.object({ removed: z.literal(true) }).passthrough(), office(OFFICE_HOME_ROUTES.remove), post({ app, id, baseRevision })),
};
