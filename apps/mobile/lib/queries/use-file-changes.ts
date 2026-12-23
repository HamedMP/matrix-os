import { useQueryClient } from "@tanstack/react-query";

import { fileName } from "@/lib/computer-files";
import {
  parentFolder,
  refreshFiles,
  writeMovedFile,
  writeRestoredFile,
} from "@/lib/queries/file-directory-cache";
import { useActiveGateway, type GatewaySession } from "@/lib/queries/use-active-gateway";
import { fetchFileList, fileReadFailure, mobileQueryKeys, type FileEntry, type FileListResponse } from "@/lib/requests";
import type { RequestAnswer } from "@/lib/requests/answers";
import {
  moveFileToTrash,
  renameFile,
  restoreFromTrash,
  type TrashReceipt,
} from "@/lib/requests/file-changes";

/** A file or folder in the owner's home. */
export interface HomeFile {
  path: string;
  type: FileEntry["type"];
}

/**
 * Why a change was not made: the file is gone, something else has its name or
 * place, the computer does not allow it, or it could not be reached.
 */
export type FileChangeFailure = "missing" | "taken" | "refused" | "failed";
export type FileChangeResult<T> = { ok: true; value: T } | { ok: false; reason: FileChangeFailure };

type Answer<T> = RequestAnswer<T> | { ok: false; status: null };

const failed = (reason: FileChangeFailure) => ({ ok: false, reason }) as const;
/** The gateway leaves these out of every list. */
const isHidden = (name: string) => name.startsWith(".");

/**
 * Renames files and folders, moves them to the Trash and brings them back. The
 * lists change once the computer has answered. After a failure the folder is
 * read again, which also tells whether a change was made whose answer was lost.
 * None of these reject.
 */
export function useFileChanges() {
  const client = useQueryClient();
  const { userId, computerKey, session } = useActiveGateway();
  const scope = { userId, computerKey };
  const listKey = (folder: string) => mobileQueryKeys.files(userId, computerKey, folder);

  async function ask<T>(request: (gateway: GatewaySession) => Promise<RequestAnswer<T>>): Promise<Answer<T>> {
    try {
      const gateway = await session();
      if (gateway) return await request(gateway);
    } catch (error: unknown) {
      console.warn("[files] change unanswered", error instanceof Error ? error.name : "unknown");
    }
    return { ok: false, status: null };
  }

  /** What is in the folder now, or null when that cannot be read. */
  async function readNames(folder: string): Promise<Set<string> | null> {
    try {
      const gateway = await session();
      if (!gateway) return null;
      await client.cancelQueries({ queryKey: listKey(folder) });
      const { entries } = await client.fetchQuery({
        queryKey: listKey(folder),
        queryFn: () => fetchFileList(gateway.getToken ?? gateway.token, gateway.gatewayUrl, folder),
        staleTime: 0,
      });
      return new Set(entries.map((entry) => entry.name));
    } catch (error: unknown) {
      console.warn("[files] folder unavailable after a change", error instanceof Error ? error.name : "unknown");
      return fileReadFailure(error) === "missing" ? new Set() : null;
    }
  }

  /** Whether the list the person sees has something with this path. */
  const isTaken = (path: string) => client.getQueryData<FileListResponse>(listKey(parentFolder(path)))
    ?.entries.some((entry) => entry.name === fileName(path)) ?? false;

  /** Whether a file that a change was refused for is gone. */
  const isGone = (path: string, status: number | null, names: Set<string> | null) => (
    names && !isHidden(fileName(path)) ? !names.has(fileName(path)) : status === 404
  );

  const refused = (status: number | null) => failed(status === null || status === 404 ? "failed" : "refused");

  async function rename(file: HomeFile, to: string): Promise<FileChangeResult<null>> {
    const answer = await ask(({ getToken, token, gatewayUrl }) => renameFile(getToken ?? token, gatewayUrl, file.path, to));
    if (answer.ok) {
      await writeMovedFile(client, scope, file.path, to);
      refreshFiles(client, scope, { previews: false });
      return { ok: true, value: null };
    }
    const { status } = answer;
    const names = await readNames(parentFolder(file.path));
    const toIsThere = names?.has(fileName(to)) ?? null;
    // A name that lists leave out can be taken without showing here.
    if (status === 409 && (toIsThere !== false || isHidden(fileName(to)))) return failed("taken");
    if (isGone(file.path, status, names)) {
      await writeMovedFile(client, scope, file.path, toIsThere ? to : null);
      refreshFiles(client, scope, { previews: !toIsThere });
      return toIsThere ? { ok: true, value: null } : failed("missing");
    }
    return refused(status);
  }

  /** The value is what brings it back, or null on a computer that cannot say. */
  async function moveToTrash({ path }: HomeFile): Promise<FileChangeResult<TrashReceipt | null>> {
    const answer = await ask(({ getToken, token, gatewayUrl }) => moveFileToTrash(getToken ?? token, gatewayUrl, path));
    const { status } = answer.ok ? { status: 200 } : answer;
    const gone = answer.ok || isGone(path, status, await readNames(parentFolder(path)));
    if (gone) {
      await writeMovedFile(client, scope, path, null);
      refreshFiles(client, scope, { previews: !answer.ok });
    }
    if (answer.ok) return { ok: true, value: answer.value };
    return gone ? failed("missing") : refused(status);
  }

  async function restore(file: HomeFile, receipt: TrashReceipt): Promise<FileChangeResult<null>> {
    const answer = await ask(({ getToken, token, gatewayUrl }) => restoreFromTrash(getToken ?? token, gatewayUrl, receipt));
    if (!answer.ok) {
      const { status } = answer;
      const isBack = (await readNames(parentFolder(file.path)))?.has(fileName(file.path)) === true;
      if (status === 409) return failed("taken");
      // Nothing in the Trash and the file in its place: an earlier try did it.
      if (!isBack) return failed(status === null ? "failed" : status === 404 ? "missing" : "refused");
    }
    writeRestoredFile(client, scope, file);
    refreshFiles(client, scope, { previews: true });
    return { ok: true, value: null };
  }

  return { isTaken, rename, moveToTrash, restore };
}
