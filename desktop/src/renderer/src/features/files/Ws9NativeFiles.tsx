import { useCallback, useEffect, useMemo } from "react";
import { toast } from "sonner";
import {
  FileVersionsResponseSchema,
  FilesListPageSchema,
  FilesSearchResultSchema,
  FilesTextSearchResultSchema,
  FilesRecentsResponseSchema,
  FilesTagsResponseSchema,
  FilesVersionRestoreResponseSchema,
  FilesJobResultSchema,
  type FilesJobResult,
  type MatrixComputer,
} from "@matrix-os/contracts";
import {
  FILE_TRANSFER_HEADER,
  FilesExplorer,
  FilesListingChangedError,
  FilesProviderError,
  FilesJobError,
  filesJobErrorForStatus,
  createFilesViewPreferences,
  filesErrorForStatus,
  previewRangeHeader,
  setFilesListingScope,
  type FilesComputer,
  type FilesProvider,
} from "@matrix-os/ui/files-explorer";
import { AppError } from "../../../../shared/app-error";
import type { ApiClient } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { useFilesNavigation } from "../../stores/files-navigation";
import { isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { openExactFileInDesktopEditor } from "../editor/desktop-editor-store";
import { openFileWithDefaultApp, openWithFailureMessage } from "./office-open-with";

const MAX_COMPUTERS = 32;

function asFilesError(error: unknown): unknown {
  if (error instanceof AppError && typeof error.httpStatus === "number") return new FilesProviderError(filesErrorForStatus(error.httpStatus));
  if (error instanceof AppError) return new FilesProviderError("offline");
  return error;
}

const VIEW_PREFERENCES_KEY = "matrix.ws9.files.views.v1";
const viewPreferences = createFilesViewPreferences({
  load() {
    try {
      const raw = window.localStorage.getItem(VIEW_PREFERENCES_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (error: unknown) {
      console.warn("[files] Saved views unreadable:", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  },
  save(entries) {
    try {
      window.localStorage.setItem(VIEW_PREFERENCES_KEY, JSON.stringify(entries));
    } catch (error: unknown) {
      console.warn("[files] Views not saved:", error instanceof Error ? error.name : "UnknownError");
    }
  },
});

async function nativeJob(api: ApiClient, path: string, body: unknown): Promise<FilesJobResult> {
  try {
    return FilesJobResultSchema.parse(await api.post<unknown>(path, body, { timeoutMs: 120_000 }));
  } catch (error: unknown) {
    if (error instanceof AppError && typeof error.httpStatus === "number") throw new FilesJobError(filesJobErrorForStatus(error.httpStatus));
    if (error instanceof AppError) throw new FilesJobError("offline");
    throw error;
  }
}

export function nativeFilesProvider(api: ApiClient): FilesProvider {
  return {
    async read(path, maxBytes, signal) {
      try {
        // A prefix read: a file over the preview cap shows its beginning instead of "No preview".
        return await api.getBlob(`/api/files/media?${new URLSearchParams({ path })}`, { maxBytes, signal, headers: previewRangeHeader(maxBytes) });
      } catch (error: unknown) {
        if (error instanceof AppError && error.httpStatus === 416) return new Blob([]);
        throw asFilesError(error);
      }
    },
    tags: {
      async inDir(dir) { try { return FilesTagsResponseSchema.parse(await api.get<unknown>(`/api/files/tags?${new URLSearchParams({ dir })}`)); } catch (error: unknown) { throw asFilesError(error); } },
      async withTag(tag) { try { return FilesTagsResponseSchema.parse(await api.get<unknown>(`/api/files/tags?${new URLSearchParams({ tag })}`)); } catch (error: unknown) { throw asFilesError(error); } },
      async set(path, tag, on) { try { await api.post("/api/files/tags", { path, tag, on }); } catch (error: unknown) { throw asFilesError(error); } },
      async move(from, to) { try { await api.post("/api/files/tags/move", { from, to }); } catch (error: unknown) { throw asFilesError(error); } },
    },
    recents: {
      async list() { try { return FilesRecentsResponseSchema.parse(await api.get<unknown>("/api/files/recents")); } catch (error: unknown) { throw asFilesError(error); } },
      async record(path) { try { await api.post("/api/files/recents", { path }); } catch (error: unknown) { throw asFilesError(error); } },
    },
    async textSearch(query, signal) {
      try {
        const params = new URLSearchParams({
          q: query.q, path: query.path,
          ...(query.caseSensitive ? { caseSensitive: "true" } : {}),
          ...(query.wholeWord ? { wholeWord: "true" } : {}),
          ...(query.regex ? { regex: "true" } : {}),
        });
        return FilesTextSearchResultSchema.parse(await api.get<unknown>(`/api/files/text-search?${params}`, { signal }));
      } catch (error: unknown) {
        throw asFilesError(error);
      }
    },
    async search(query, options) {
      try {
        const params = new URLSearchParams({ q: query, limit: "100", ...(options.content ? { content: "true" } : {}) });
        return FilesSearchResultSchema.parse(await api.get<unknown>(`/api/files/search?${params}`, { signal: options.signal }));
      } catch (error: unknown) {
        throw asFilesError(error);
      }
    },
    jobs: {
      compress: (paths) => nativeJob(api, "/api/files/jobs/compress", { paths }).then((result) => result.path ?? ""),
      extract: (path) => nativeJob(api, "/api/files/jobs/extract", { path }).then((result) => result.path ?? ""),
      batchRename: (folder, renames) => nativeJob(api, "/api/files/jobs/batch-rename", { folder, renames }).then((result) => result.renamed ?? 0),
    },
    mutate: {
      async mkdir(path, options = {}) {
        try {
          // Relay writes are marked, so a computer with transfers switched off refuses them.
          await api.post("/api/files/mkdir", { path }, { signal: options.signal, ...(options.transfer ? { headers: { [FILE_TRANSFER_HEADER]: "1" } } : {}) });
        } catch (error: unknown) {
          if (options.signal?.aborted) throw error;
          throw asFilesError(error);
        }
      },
      /** New folder: created only if the name is free; `identity` lets Escape remove exactly that empty folder. */
      async mkdirNew(path) {
        try {
          const body = await api.post<{ identity?: unknown }>("/api/files/mkdir-exclusive", { path });
          if (typeof body.identity !== "string") throw new FilesProviderError("unavailable");
          return { identity: body.identity };
        } catch (error: unknown) {
          if (error instanceof AppError && error.httpStatus === 409) return "exists";
          throw asFilesError(error);
        }
      },
      async removeNewFolder(path, identity) {
        try {
          const body = await api.post<{ removed?: unknown }>("/api/files/rmdir-if-new", { path, identity });
          return body.removed === true;
        } catch (error: unknown) {
          throw asFilesError(error);
        }
      },
      async write(path, data, options) {
        try {
          const params = new URLSearchParams({ path, ...(options.replace ? { force: "true" } : {}) });
          const headers = { "content-type": "application/octet-stream", ...(options.transfer ? { [FILE_TRANSFER_HEADER]: "1" } : {}) };
          await api.putBytes(`/api/files/blob?${params}`, data, headers, { signal: options.signal, timeoutMs: 60_000 });
          return "written";
        } catch (error: unknown) {
          if (error instanceof AppError && error.httpStatus === 409) return "exists";
          throw asFilesError(error);
        }
      },
      async rename(from, to) { try { await api.post("/api/files/rename", { from, to }); } catch (error: unknown) { throw asFilesError(error); } },
      async duplicate(path) { try { await api.post("/api/files/duplicate", { path }); } catch (error: unknown) { throw asFilesError(error); } },
      async trash(path) {
        try {
          const body = await api.post<{ trashPath?: unknown; entryId?: unknown }>("/api/files/delete", { path, withUndo: true });
          if (typeof body.trashPath !== "string") throw new FilesProviderError("unavailable");
          return { trashPath: body.trashPath, ...(typeof body.entryId === "string" ? { entryId: body.entryId } : {}) };
        } catch (error: unknown) {
          throw asFilesError(error);
        }
      },
      async restore(receipt) { try { await api.post("/api/files/trash/restore", receipt); } catch (error: unknown) { throw asFilesError(error); } },
      /** A move's source goes to Trash only while it still holds the bytes that were copied. */
      async trashIfUnchanged(path, expect, signal, repeat) {
        try {
          // A key makes a repeat return the committed receipt; recover-only never trashes.
          const keyed = repeat?.key ? { key: repeat.key, ...(repeat.recoverOnly ? { recoverOnly: true } : {}) } : {};
          const body = await api.post<{ trashPath?: unknown; entryId?: unknown }>("/api/files/delete-if-unchanged", { path, expect, ...keyed }, { signal, timeoutMs: 30_000 });
          if (typeof body.trashPath !== "string") throw new FilesProviderError("unavailable");
          return { trashPath: body.trashPath, ...(typeof body.entryId === "string" ? { entryId: body.entryId } : {}) };
        } catch (error: unknown) {
          if (signal?.aborted) throw error;
          if (error instanceof AppError && error.httpStatus === 409) return "changed";
          // 404 to a recover-only repeat: the first request never committed, so nothing was trashed.
          if (error instanceof AppError && error.httpStatus === 404 && repeat?.recoverOnly) return "changed";
          throw asFilesError(error);
        }
      },
    },
    versions: {
      async list(path) {
        try {
          return FileVersionsResponseSchema.parse(await api.get<unknown>(`/api/files/versions?${new URLSearchParams({ path })}`));
        } catch (error: unknown) {
          throw asFilesError(error);
        }
      },
      async restore(path, commit) {
        try {
          return FilesVersionRestoreResponseSchema.parse(await api.post<unknown>("/api/files/versions/restore", { path, commit }));
        } catch (error: unknown) {
          throw asFilesError(error);
        }
      },
    },
    async list(path, options = {}) {
      const query = new URLSearchParams({ path, limit: String(options.limit ?? 500) });
      if (options.cursor) query.set("cursor", options.cursor);
      try {
        return FilesListPageSchema.parse(await api.get<unknown>(`/api/files/list?${query}`, { signal: options.signal }));
      } catch (error: unknown) {
        if (options.signal?.aborted) throw error;
        // The listing this cursor paged through is gone: paging starts over (as the Web provider does).
        if (error instanceof AppError && error.httpStatus === 409 && options.cursor) throw new FilesListingChangedError();
        if (error instanceof AppError && typeof error.httpStatus === "number") throw new FilesProviderError(filesErrorForStatus(error.httpStatus));
        if (error instanceof AppError) throw new FilesProviderError("offline");
        throw error;
      }
    },
  };
}

function computerId(computer: MatrixComputer): string {
  return `computer:${computer.runtimeSlot}`;
}

/**
 * Electron Desktop mount of the shared WS-9 `FilesExplorer` (spec 2787 F-1, F-2):
 * every Matrix computer the owner can switch to is listed, and each one is read
 * through a client bound to its own runtime slot, so browsing another computer
 * never switches the app's active computer.
 */
// swarm-stub: useStudioComputers() + clientFor(computerId) from WS-3; `This Mac` (local provider) lands in B2.
export function Ws9NativeFiles({ transfersDisabled = false, onOpenOrganizationDrives }: { transfersDisabled?: boolean; onOpenOrganizationDrives?: () => void } = {}) {
  const api = useConnection((state) => state.api);
  const activeSlot = useConnection((state) => state.runtimeSlot);
  const runtimeComputers = useRuntimeComputers((state) => state.computers);
  const authGeneration = useConnection((state) => state.authGeneration);
  // Cached offline listings belong to this sign-in only (idempotent; runs before the explorer reads the cache).
  setFilesListingScope(`native:${authGeneration}`);
  const refresh = useRuntimeComputers((state) => state.refresh);
  useEffect(() => { void refresh(); }, [refresh]);

  const computers = useMemo<FilesComputer[]>(() => {
    if (!api) return [];
    const listed = runtimeComputers.length > 0
      ? runtimeComputers.slice(0, MAX_COMPUTERS)
      : null;
    // Requests carry this computer and sign-in; the main process cancels any that outlive them.
    const bound = nativeFilesProvider(api.forRuntime(activeSlot).forSession({ runtimeSlot: activeSlot, authGeneration }));
    if (!listed) {
      return [{ id: `computer:${activeSlot}`, name: "Main computer", kind: "cloud", status: "online", provider: bound }];
    }
    return listed.map((computer) => ({
      id: computerId(computer),
      name: computer.label,
      kind: "cloud" as const,
      status: computer.availability === "available" ? "online" as const : computer.availability === "starting" ? "connecting" as const : "offline" as const,
      // The platform routes by the sign-in's computer before the requested one, so only the active
      // computer is read: a request "for" another would be answered by this one. WS-3 #4193.
      provider: computer.runtimeSlot === activeSlot ? bound : null,
    }));
  }, [activeSlot, api, authGeneration, runtimeComputers]);

  const openFile = useCallback((computer: FilesComputer, path: string) => {
    const connection = useConnection.getState();
    if (!connection.api) return;
    const slot = computer.id.slice("computer:".length);
    if (slot !== connection.runtimeSlot) {
      // Other computers' files open in that computer's apps once Studio tabs are per computer (WS-3).
      toast("Switch to this computer to open its files.");
      return;
    }
    const generation = connection.authGeneration;
    const isCurrent = () => useConnection.getState().runtimeSlot === slot && useConnection.getState().authGeneration === generation;
    void openFileWithDefaultApp(path, { api: connection.api.forRuntime(slot), isCurrent }).then((result) => {
      if (result.status === "opened") return;
      // The account or computer changed while the file was opening: open nothing anywhere.
      if (result.status === "stale" || !isCurrent()) return;
      if (result.status === "failed") toast.error(openWithFailureMessage(result.app, path));
      else if (!openExactFileInDesktopEditor(path)) toast.error("The file could not be opened in the editor.");
    });
  }, []);

  // "Open in Files" and project-folder requests (chat links, Projects, Desktop menus).
  const navigation = useFilesNavigation((state) => state.request);
  // The request is read during render; the effect below only clears it from the store.
  const current = navigation !== null && navigation.runtimeSlot === activeSlot && navigation.authGeneration === authGeneration
    && isCurrentRuntimeGeneration(navigation.generation) && !navigation.driveScopeId;
  const request = useMemo(() => {
    if (!navigation || !current) return null;
    const path = navigation.project && navigation.directory === false ? navigation.path.split("/").slice(0, -1).join("/") : navigation.path;
    return { location: { computerId: `computer:${activeSlot}`, path } };
  }, [activeSlot, current, navigation]);
  useEffect(() => {
    // Drive links are left for today's Files, which FilesWorkspace shows for them.
    if (!navigation || navigation.driveScopeId) return;
    useFilesNavigation.getState().consume(navigation);
  }, [navigation]);

  const initial = computers.find((computer) => computer.id === `computer:${activeSlot}`);
  return (
    <div className="h-full w-full" data-ws9-files>
      <FilesExplorer computers={computers} initialLocation={initial ? { computerId: initial.id, path: "" } : undefined} request={request} transfersDisabled={transfersDisabled} onOpenFile={openFile} viewPreferences={viewPreferences} onOpenOrganizationDrives={onOpenOrganizationDrives} />
    </div>
  );
}
