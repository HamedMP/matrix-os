import {
  FileEntrySchema,
  type FileEntry,
  FilesJobResultSchema,
  type FilesJobResult,
  FilesSearchResultSchema,
  FilesTextSearchResultSchema,
  FilesRecentsResponseSchema,
  FilesTagsResponseSchema,
  type FileTag,
  type FilesRecentsResponse,
  type FilesTagsResponse,
  type FilesSearchResult,
  type FilesTextSearchResult,
  FileVersionsResponseSchema,
  FilesListPageSchema,
  FilesVersionRestoreResponseSchema,
  type FileVersionsResponse,
  type FilesListPage,
  FilesTrashListResponseSchema,
  type FilesTrashEntry,
  type FilesTrashListResponse,
} from "@matrix-os/contracts";
import { projectAgentContextFileLocationRequest, projectAgentContextFilesPath } from "../chat/project-agent-context";

// swarm-stub: `clientFor(computerId).files` from WS-3 on WS-2 `client.computer(slot)`.
// Until those land, each computer row carries its own provider; the gateway one
// below talks to that computer's `/api/files/*`.

export type FilesErrorCode = "offline" | "no_access" | "not_found" | "unavailable" | "excluded";

export class FilesProviderError extends Error {
  constructor(readonly code: FilesErrorCode) {
    super(`Files request failed: ${code}`);
    this.name = "FilesProviderError";
  }
}

/**
 * The computer no longer has the listing a cursor was paging through (it
 * expired, or the folder was listed afresh too many times since). The pages
 * read so far may not line up with a new listing, so paging starts over.
 */
export class FilesListingChangedError extends FilesProviderError {
  constructor() {
    super("unavailable");
    this.name = "FilesListingChangedError";
  }
}

/**
 * Reads a folder page by page, up to `max` entries. When the computer answers
 * that the listing changed under the cursor, it starts again from page one,
 * once; a second time is an error like any other.
 */
export async function listWholeFolder(
  provider: Pick<FilesProvider, "list">,
  path: string,
  options: { max: number; signal?: AbortSignal; onPartial?: (entries: FileEntry[]) => void },
): Promise<{ entries: FileEntry[]; truncated: boolean }> {
  for (let attempt = 0; ; attempt += 1) {
    const collected: FileEntry[] = [];
    let cursor: string | undefined;
    try {
      do {
        const page = await provider.list(path, { cursor, signal: options.signal });
        if (options.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
        collected.push(...page.entries);
        cursor = page.nextCursor ?? undefined;
        if (cursor && collected.length < options.max) options.onPartial?.(collected);
      } while (cursor && collected.length < options.max);
      return { entries: collected.slice(0, options.max), truncated: Boolean(cursor) || collected.length > options.max };
    } catch (error: unknown) {
      if (!(error instanceof FilesListingChangedError) || attempt > 0) throw error;
    }
  }
}

export interface FilesListOptions {
  cursor?: string;
  limit?: number;
  signal?: AbortSignal;
}

/** A project as the Studio panel names it; `id` is null when the computer's project list has none. */
export interface FilesProjectRef {
  id: string | null;
  slug: string;
}

export interface FilesProvider {
  list(path: string, options?: FilesListOptions): Promise<FilesListPage>;
  /**
   * A project's folder as this provider addresses it (home-relative on a gateway), or null when the
   * computer can't place it. Absent on providers that take the host's absolute folder as is (This computer).
   */
  projectRoot?(project: FilesProjectRef, signal?: AbortSignal): Promise<string | null>;
  /** One entry as it is right now (hidden files included); null when nothing is there. */
  stat?(path: string, signal?: AbortSignal): Promise<Pick<FileEntry, "type" | "size" | "modified"> | null>;
  /** A URL an <img> can load, when the provider serves raw files without extra headers. */
  rawUrl?(path: string): string;
  /** Up to `maxBytes` of a file, for previews and Quick Look. */
  read?(path: string, maxBytes: number, signal?: AbortSignal): Promise<Blob>;
  /** F-1 colour tags on this computer. */
  tags?: {
    inDir(dir: string): Promise<FilesTagsResponse>;
    withTag(tag: FileTag): Promise<FilesTagsResponse>;
    set(path: string, tag: FileTag, on: boolean): Promise<void>;
    move(from: string, to: string): Promise<void>;
  };
  /** F-1 Recent: files opened on this computer. */
  recents?: {
    list(): Promise<FilesRecentsResponse>;
    record(path: string): Promise<void>;
  };
  /** F-16 project text search (ripgrep on the computer). */
  textSearch?(query: { q: string; path: string; caseSensitive: boolean; wholeWord: boolean; regex: boolean }, signal: AbortSignal): Promise<FilesTextSearchResult>;
  /** F-7 name/content search on this computer. */
  search?(query: string, options: { content: boolean; signal: AbortSignal }): Promise<FilesSearchResult>;
  /** F-11 changes; a computer without them shows a read-only menu. */
  mutate?: FilesMutations;
  jobs?: FilesJobs;
  /** F-1 Trash on this computer: what was moved there, put back, and empty. */
  trash?: {
    list(): Promise<FilesTrashListResponse>;
    /**
     * "conflict": something already sits at the item's original place. "changed": that Trash entry
     * was replaced since it was listed. Either way the item stays in Trash.
     */
    restore(entry: Pick<FilesTrashEntry, "trashPath" | "entryId">): Promise<"restored" | "conflict" | "changed">;
    empty(): Promise<{ deleted: number }>;
  };
  /** F-6 version history (`files.versions.*`); absent when the computer has none. */
  versions?: {
    list(path: string): Promise<FileVersionsResponse>;
    restore(path: string, commit: string): Promise<{ commit: string }>;
  };
}

export interface FilesTrashReceipt {
  trashPath: string;
  entryId?: string;
}

/** A file's content revision: its byte length and the lowercase hex SHA-256 of its bytes. */
export interface FileRevision {
  size: number;
  sha256: string;
}

/**
 * `trashIfUnchanged` against a gateway's `POST /api/files/delete-if-unchanged`,
 * for any provider that has an authenticated `fetch` to that gateway.
 */
export async function gatewayTrashIfUnchanged(
  fetchFn: typeof fetch, gatewayUrl: string, path: string, expect: FileRevision, signal?: AbortSignal,
): Promise<FilesTrashReceipt | "changed"> {
  const timeout = AbortSignal.timeout(30_000);
  let response: Response;
  try {
    response = await fetchFn(`${gatewayUrl}/api/files/delete-if-unchanged`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path, expect }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error: unknown) {
    if (signal?.aborted) throw error;
    throw new FilesProviderError("offline");
  }
  if (response.status === 409) return "changed";
  if (!response.ok) throw new FilesProviderError(filesErrorForResponse(response));
  const body = await response.json() as { trashPath?: unknown; entryId?: unknown };
  if (typeof body.trashPath !== "string") throw new FilesProviderError("unavailable");
  return { trashPath: body.trashPath, ...(typeof body.entryId === "string" ? { entryId: body.entryId } : {}) };
}

/** Why a file job (Compress, Extract, batch Rename) was refused; the UI says it in plain words. */
export type FilesJobErrorCode = "conflict" | "too_large" | "unsafe_archive" | "busy" | "not_found" | "no_access" | "offline" | "unavailable";

export class FilesJobError extends Error {
  constructor(readonly code: FilesJobErrorCode) {
    super(code);
    this.name = "FilesJobError";
  }
}

export function filesJobErrorForStatus(status: number): FilesJobErrorCode {
  if (status === 409) return "conflict";
  if (status === 413) return "too_large";
  if (status === 422) return "unsafe_archive";
  if (status === 429) return "busy";
  if (status === 404 || status === 400) return "not_found";
  if (status === 401 || status === 403) return "no_access";
  if (status === 502 || status === 504) return "offline";
  return "unavailable";
}

/** F-11 file jobs on one computer; absent when its gateway has none. */
export interface FilesJobs {
  /** Zips items of one folder next to them; resolves with the archive's path. */
  compress(paths: readonly string[]): Promise<string>;
  /** Unzips into a new folder next to the archive; resolves with the folder's path. */
  extract(path: string): Promise<string>;
  batchRename(folder: string, renames: ReadonlyArray<{ from: string; to: string }>): Promise<number>;
}

export interface FilesMutations {
  mkdir(path: string): Promise<void>;
  /** Writes bytes; without `replace` an existing file answers "exists" instead of being overwritten. */
  write(path: string, data: Blob, options: { replace: boolean; signal?: AbortSignal }): Promise<"written" | "exists">;
  rename(from: string, to: string): Promise<void>;
  duplicate(path: string): Promise<void>;
  /** Moves to the computer's Trash and returns what Undo needs. */
  trash(path: string): Promise<FilesTrashReceipt>;
  /**
   * Moves a file to Trash only if it still holds exactly these bytes, compared and
   * trashed in one step on the computer; "changed" when it holds anything else.
   * A move between computers removes its source files with this and nothing else.
   */
  trashIfUnchanged?(path: string, expect: FileRevision, signal?: AbortSignal): Promise<FilesTrashReceipt | "changed">;
  restore(receipt: FilesTrashReceipt): Promise<void>;
}

export type FilesComputerKind = "cloud" | "this_mac" | "ssh";
export type FilesComputerStatus = "online" | "offline" | "connecting";

export interface FilesComputer {
  /** WS-3 `StudioComputerIdSchema` form: `local`, `ssh:<name>`, `computer:<slot>`. */
  id: string;
  name: string;
  kind: FilesComputerKind;
  status: FilesComputerStatus;
  /** Null for a computer with no file service yet (F-14, e.g. SSH-only before herdr.files). */
  provider: FilesProvider | null;
}

const REQUEST_TIMEOUT_MS = 10_000;
const FileStatSchema = FileEntrySchema.pick({ type: true, size: true, modified: true });

/** `Range` for the first `maxBytes` bytes of a file (preview and relay reads). An empty file answers 416. */
export function previewRangeHeader(maxBytes: number): Record<string, string> {
  return { Range: `bytes=0-${Math.max(0, Math.floor(maxBytes) - 1)}` };
}
export const FILES_PAGE_SIZE = 500;

export function filesErrorForStatus(status: number): FilesErrorCode {
  if (status === 401 || status === 403) return "no_access";
  if (status === 404 || status === 400) return "not_found";
  if (status === 502 || status === 504) return "offline";
  return "unavailable";
}

/**
 * The error a Files response stands for. A folder the computer's Files root leaves out (D9: keys, passwords,
 * Matrix's own data) is "excluded", never mistaken for missing or forbidden.
 */
export function filesErrorForResponse(response: Response): FilesErrorCode {
  if (response.status === 403 && response.headers.get("x-files-excluded") === "1") return "excluded";
  return filesErrorForResponse(response);
}

/** A computer's gateway Files API (`/api/files/list` with paging). */
export function createGatewayFilesProvider(
  gatewayUrl: string,
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): FilesProvider {
  return {
    async list(path, options = {}) {
      const query = new URLSearchParams({ path, limit: String(options.limit ?? FILES_PAGE_SIZE) });
      if (options.cursor) query.set("cursor", options.cursor);
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      let response: Response;
      try {
        response = await fetchFn(`${gatewayUrl}/api/files/list?${query}`, {
          cache: "no-store",
          signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
        });
      } catch (error: unknown) {
        if (options.signal?.aborted) throw error;
        throw new FilesProviderError("offline");
      }
      if (response.status === 409 && options.cursor) throw new FilesListingChangedError();
      if (!response.ok) throw new FilesProviderError(filesErrorForResponse(response));
      return FilesListPageSchema.parse(await response.json());
    },
    async projectRoot(project, signal) {
      // The owner Files handoff the Chat file tree uses; only the gateway knows its home.
      const route = projectAgentContextFileLocationRequest(project.slug, project.id);
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      let response: Response;
      try {
        response = await fetchFn(`${gatewayUrl}${route}`, { cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      } catch (error: unknown) {
        if (signal?.aborted) throw error;
        throw new FilesProviderError("offline");
      }
      if (response.status === 404 || response.status === 400) return null;
      if (!response.ok) throw new FilesProviderError(filesErrorForResponse(response));
      return projectAgentContextFilesPath(await response.json());
    },
    async stat(path, signal) {
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      let response: Response;
      try {
        response = await fetchFn(`${gatewayUrl}/api/files/stat?${new URLSearchParams({ path })}`, {
          cache: "no-store",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch (error: unknown) {
        if (signal?.aborted) throw error;
        throw new FilesProviderError("offline");
      }
      if (response.status === 404) return null;
      if (!response.ok) throw new FilesProviderError(filesErrorForResponse(response));
      return FileStatSchema.parse(await response.json());
    },
    rawUrl: (path) => `${gatewayUrl}/files/${path.split("/").map(encodeURIComponent).join("/")}`,
    async read(path, maxBytes, signal) {
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS * 3);
      // Raw bytes (the /files/ route decodes text), and only the beginning of a big file.
      const response = await fetchFn(`${gatewayUrl}/api/files/media?${new URLSearchParams({ path })}`, {
        cache: "no-store",
        headers: previewRangeHeader(maxBytes),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (response.status === 416) return new Blob([]);
      if (!response.ok) throw new FilesProviderError(filesErrorForResponse(response));
      return readBounded(response, maxBytes);
    },
    tags: {
      inDir: (dir) => getJson(fetchFn, `${gatewayUrl}/api/files/tags?${new URLSearchParams({ dir })}`).then((body) => FilesTagsResponseSchema.parse(body)),
      withTag: (tag) => getJson(fetchFn, `${gatewayUrl}/api/files/tags?${new URLSearchParams({ tag })}`).then((body) => FilesTagsResponseSchema.parse(body)),
      set: (path, tag, on) => postJson(fetchFn, `${gatewayUrl}/api/files/tags`, { path, tag, on }).then(() => undefined),
      move: (from, to) => postJson(fetchFn, `${gatewayUrl}/api/files/tags/move`, { from, to }).then(() => undefined),
    },
    recents: {
      list: () => getJson(fetchFn, `${gatewayUrl}/api/files/recents`).then((body) => FilesRecentsResponseSchema.parse(body)),
      record: (path) => postJson(fetchFn, `${gatewayUrl}/api/files/recents`, { path }).then(() => undefined),
    },
    async textSearch(query, signal) {
      const params = new URLSearchParams({
        q: query.q, path: query.path,
        ...(query.caseSensitive ? { caseSensitive: "true" } : {}),
        ...(query.wholeWord ? { wholeWord: "true" } : {}),
        ...(query.regex ? { regex: "true" } : {}),
      });
      let response: Response;
      try {
        response = await fetchFn(`${gatewayUrl}/api/files/text-search?${params}`, { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) });
      } catch (error: unknown) {
        if (signal.aborted) throw error;
        throw new FilesProviderError("offline");
      }
      if (!response.ok) throw new FilesProviderError(filesErrorForResponse(response));
      return FilesTextSearchResultSchema.parse(await response.json());
    },
    async search(query, options) {
      const params = new URLSearchParams({ q: query, limit: "100", ...(options.content ? { content: "true" } : {}) });
      let response: Response;
      try {
        response = await fetchFn(`${gatewayUrl}/api/files/search?${params}`, { cache: "no-store", signal: options.signal });
      } catch (error: unknown) {
        if (options.signal.aborted) throw error;
        throw new FilesProviderError("offline");
      }
      if (!response.ok) throw new FilesProviderError(filesErrorForResponse(response));
      return FilesSearchResultSchema.parse(await response.json());
    },
    jobs: {
      compress: (paths) => postJob(fetchFn, `${gatewayUrl}/api/files/jobs/compress`, { paths }).then((result) => result.path ?? ""),
      extract: (path) => postJob(fetchFn, `${gatewayUrl}/api/files/jobs/extract`, { path }).then((result) => result.path ?? ""),
      batchRename: (folder, renames) => postJob(fetchFn, `${gatewayUrl}/api/files/jobs/batch-rename`, { folder, renames }).then((result) => result.renamed ?? 0),
    },
    mutate: {
      mkdir: (path) => postJson(fetchFn, `${gatewayUrl}/api/files/mkdir`, { path }).then(() => undefined),
      async write(path, data, options) {
        const params = new URLSearchParams({ path, ...(options.replace ? { force: "true" } : {}) });
        let response: Response;
        try {
          response = await fetchFn(`${gatewayUrl}/api/files/blob?${params}`, {
            method: "PUT",
            headers: { "content-type": "application/octet-stream" },
            body: data,
            signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS * 6)]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS * 6),
          });
        } catch (error: unknown) {
          if (options.signal?.aborted) throw error;
          throw new FilesProviderError("offline");
        }
        if (response.status === 409) return "exists";
        if (!response.ok) throw new FilesProviderError(filesErrorForResponse(response));
        return "written";
      },
      rename: (from, to) => postJson(fetchFn, `${gatewayUrl}/api/files/rename`, { from, to }).then(() => undefined),
      duplicate: (path) => postJson(fetchFn, `${gatewayUrl}/api/files/duplicate`, { path }).then(() => undefined),
      async trash(path) {
        const body = await postJson(fetchFn, `${gatewayUrl}/api/files/delete`, { path, withUndo: true }) as { trashPath?: unknown; entryId?: unknown };
        if (typeof body.trashPath !== "string") throw new FilesProviderError("unavailable");
        return { trashPath: body.trashPath, ...(typeof body.entryId === "string" ? { entryId: body.entryId } : {}) };
      },
      trashIfUnchanged: (path, expect, signal) => gatewayTrashIfUnchanged(fetchFn, gatewayUrl, path, expect, signal),
      restore: (receipt) => postJson(fetchFn, `${gatewayUrl}/api/files/trash/restore`, receipt).then(() => undefined),
    },
    trash: {
      list: () => getJson(fetchFn, `${gatewayUrl}/api/files/trash`).then((body) => FilesTrashListResponseSchema.parse(body)),
      async restore({ trashPath, entryId }) {
        let response: Response;
        try {
          response = await fetchFn(`${gatewayUrl}/api/files/trash/restore`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ trashPath, ...(entryId ? { entryId } : {}) }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
        } catch (error: unknown) {
          console.warn("[files] Request failed:", error instanceof Error ? error.name : "UnknownError");
          throw new FilesProviderError("offline");
        }
        if (response.status === 409) {
          // The gateway answers 409 for an occupied original place and for a Trash entry replaced since listing.
          const body = await response.json().catch((error: unknown) => {
            // An unreadable 409 is still a conflict; only the reason is unknown.
            console.warn("[files] Restore conflict body unreadable:", error instanceof Error ? error.name : "UnknownError");
            return null;
          }) as { error?: unknown } | null;
          return body?.error === "Trash entry changed" ? "changed" : "conflict";
        }
        if (!response.ok) throw new FilesProviderError(filesErrorForResponse(response));
        return "restored";
      },
      empty: () => postJson(fetchFn, `${gatewayUrl}/api/files/trash/empty`, {}).then((body) => ({
        deleted: typeof (body as { deleted?: unknown }).deleted === "number" ? (body as { deleted: number }).deleted : 0,
      })),
    },
    versions: {
      async list(path) {
        const response = await fetchFn(`${gatewayUrl}/api/files/versions?${new URLSearchParams({ path })}`, {
          cache: "no-store",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) throw new FilesProviderError(filesErrorForResponse(response));
        return FileVersionsResponseSchema.parse(await response.json());
      },
      async restore(path, commit) {
        const response = await fetchFn(`${gatewayUrl}/api/files/versions/restore`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path, commit }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) throw new FilesProviderError(filesErrorForResponse(response));
        return FilesVersionRestoreResponseSchema.parse(await response.json());
      },
    },
  };
}

async function getJson(fetchFn: typeof fetch, url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(url, { cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error: unknown) {
    console.warn("[files] Request failed:", error instanceof Error ? error.name : "UnknownError");
    throw new FilesProviderError("offline");
  }
  if (!response.ok) throw new FilesProviderError(filesErrorForResponse(response));
  return response.json();
}

async function postJob(fetchFn: typeof fetch, url: string, body: unknown): Promise<FilesJobResult> {
  let response: Response;
  try {
    // Jobs read and write whole folders: a longer (still bounded) wait than other requests.
    response = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
  } catch (error: unknown) {
    console.warn("[files] Job request failed:", error instanceof Error ? error.name : "UnknownError");
    throw new FilesJobError("offline");
  }
  if (!response.ok) throw new FilesJobError(filesJobErrorForStatus(response.status));
  return FilesJobResultSchema.parse(await response.json());
}

async function postJson(fetchFn: typeof fetch, url: string, body: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error: unknown) {
    console.warn("[files] Request failed:", error instanceof Error ? error.name : "UnknownError");
    throw new FilesProviderError("offline");
  }
  if (!response.ok) throw new FilesProviderError(response.status === 409 ? "unavailable" : filesErrorForResponse(response));
  return response.json();
}

/** Reads at most `maxBytes` of a response body, then cancels the rest. */
export async function readBounded(response: Response, maxBytes: number): Promise<Blob> {
  const type = response.headers.get("content-type") ?? "";
  if (!response.body) return new Blob([], { type });
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    const room = maxBytes - total;
    chunks.push(value.byteLength > room ? value.subarray(0, room) : value);
    total += Math.min(value.byteLength, room);
  }
  await reader.cancel().catch((error: unknown) => {
    console.warn("[files] Stream cancel failed:", error instanceof Error ? error.name : "UnknownError");
  });
  return new Blob(chunks as BlobPart[], { type });
}
