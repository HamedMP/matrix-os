import {
  type FileEntry,
  FileVersionsResponseSchema,
  FilesListPageSchema,
  FilesVersionRestoreResponseSchema,
  type FileVersionsResponse,
  type FilesListPage,
} from "@matrix-os/contracts";

// swarm-stub: `clientFor(computerId).files` from WS-3 on WS-2 `client.computer(slot)`.
// Until those land, each computer row carries its own provider; the gateway one
// below talks to that computer's `/api/files/*`.

export type FilesErrorCode = "offline" | "no_access" | "not_found" | "unavailable";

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

export interface FilesProvider {
  list(path: string, options?: FilesListOptions): Promise<FilesListPage>;
  /** A URL an <img> can load, when the provider serves raw files without extra headers. */
  rawUrl?(path: string): string;
  /** Up to `maxBytes` of a file, for previews and Quick Look. */
  read?(path: string, maxBytes: number, signal?: AbortSignal): Promise<Blob>;
  /** F-6 version history (`files.versions.*`); absent when the computer has none. */
  versions?: {
    list(path: string): Promise<FileVersionsResponse>;
    restore(path: string, commit: string): Promise<{ commit: string }>;
  };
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
      if (!response.ok) throw new FilesProviderError(filesErrorForStatus(response.status));
      return FilesListPageSchema.parse(await response.json());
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
      if (!response.ok) throw new FilesProviderError(filesErrorForStatus(response.status));
      return readBounded(response, maxBytes);
    },
    versions: {
      async list(path) {
        const response = await fetchFn(`${gatewayUrl}/api/files/versions?${new URLSearchParams({ path })}`, {
          cache: "no-store",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) throw new FilesProviderError(filesErrorForStatus(response.status));
        return FileVersionsResponseSchema.parse(await response.json());
      },
      async restore(path, commit) {
        const response = await fetchFn(`${gatewayUrl}/api/files/versions/restore`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path, commit }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) throw new FilesProviderError(filesErrorForStatus(response.status));
        return FilesVersionRestoreResponseSchema.parse(await response.json());
      },
    },
  };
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
