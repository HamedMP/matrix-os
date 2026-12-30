import type { QueryClient, QueryKey } from "@tanstack/react-query";

import { fileName } from "@/lib/computer-files";
import { mobileQueryKeys, type FileEntry, type FileListResponse } from "@/lib/requests";
import type { FileMatch, FileSearchResult } from "@/lib/requests/file-search";

export function appendCreatedFileEntry(
  current: FileListResponse,
  name: string,
  type: FileEntry["type"],
): FileListResponse {
  if (current.entries.some((entry) => entry.name === name)) return current;
  return {
    ...current,
    entries: [...current.entries, { name, type, gitStatus: null }],
  };
}

export interface FileCacheScope {
  userId: string;
  computerKey: string;
}

export const parentFolder = (path: string) => path.split("/").slice(0, -1).join("/");

/** Where `path` is once `from` is at `to`, or null when it went away with it. */
function movedPath(path: string, from: string, to: string | null): string | null {
  if (path !== from && !path.startsWith(`${from}/`)) return path;
  return to === null ? null : `${to}${path.slice(from.length)}`;
}

/**
 * Shows in every list and search that `from` is now at `to`, in the same
 * folder, or gone when `to` is null. Reads still on their way are called off:
 * they were asked for before the change.
 */
export async function writeMovedFile(client: QueryClient, scope: FileCacheScope, from: string, to: string | null): Promise<void> {
  const { userId, computerKey } = scope;
  const list = mobileQueryKeys.files(userId, computerKey, parentFolder(from));
  const searches = mobileQueryKeys.fileSearches(userId, computerKey);
  await Promise.all([client.cancelQueries({ queryKey: list }), client.cancelQueries({ queryKey: searches })]);

  client.setQueryData<FileListResponse>(list, (current) => current && {
    ...current,
    entries: current.entries.flatMap((entry) => {
      if (entry.name !== fileName(from)) return [entry];
      return to === null ? [] : [{ ...entry, name: fileName(to) }];
    }),
  });
  client.setQueriesData<FileSearchResult>({ queryKey: searches }, (current) => current && {
    ...current,
    matches: current.matches.flatMap((match): FileMatch[] => {
      const path = movedPath(match.path, from, to);
      return path === null ? [] : [{ ...match, path, name: fileName(path) }];
    }),
  });
  // What was read of the folder and of those in it is under paths that no longer exist.
  client.removeQueries({
    type: "inactive",
    queryKey: mobileQueryKeys.fileLists(userId, computerKey),
    predicate: ({ queryKey }: { queryKey: QueryKey }) => movedPath(String(queryKey.at(-1)), from, null) === null,
  });
}

/** Shows a file or folder that is back in its folder. */
export function writeRestoredFile(client: QueryClient, { userId, computerKey }: FileCacheScope, file: { path: string; type: FileEntry["type"] }): void {
  client.setQueryData<FileListResponse>(
    mobileQueryKeys.files(userId, computerKey, parentFolder(file.path)),
    (current) => current && appendCreatedFileEntry(current, fileName(file.path), file.type),
  );
}

/** Reads again what is on screen of the computer's files. */
export function refreshFiles(client: QueryClient, { userId, computerKey }: FileCacheScope, { previews }: { previews: boolean }): void {
  void client.invalidateQueries({ queryKey: mobileQueryKeys.fileLists(userId, computerKey) });
  void client.invalidateQueries({ queryKey: mobileQueryKeys.fileSearches(userId, computerKey) });
  if (previews) void client.invalidateQueries({ queryKey: mobileQueryKeys.filePreviews(userId, computerKey) });
}
