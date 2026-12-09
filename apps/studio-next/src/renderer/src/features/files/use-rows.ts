import type { FileTag, FilesTrashEntry } from "@matrix-os/contracts/files-api";
import { useEffect, useState } from "react";
import { filesApi, FilesApiError } from "./api";
import type { FilesLocation } from "./locations";
import { baseName, joinPath, sortEntries } from "./model";

/** One row in any Files view: a folder entry, a recent file, a tagged file or a Trash item. */
export interface FileRowData {
  key: string;
  name: string;
  /** Home-relative path (the original path for Trash items). */
  path: string;
  type: "file" | "directory";
  size?: number;
  modified?: string;
  tag?: FileTag;
  /** Present only in Trash. */
  trash?: FilesTrashEntry;
  /** Recent: when it was opened. */
  openedAt?: string;
  /** Recent / tag rows whose path no longer exists. */
  missing?: boolean;
}

export type RowsState =
  | { status: "loading"; rows: FileRowData[] }
  | { status: "ready"; rows: FileRowData[]; more: boolean }
  | { status: "error"; rows: FileRowData[]; code: "offline" | "missing" | "denied" | "failed" };

function errorCode(error: unknown): "offline" | "missing" | "denied" | "failed" {
  if (error instanceof FilesApiError) {
    if (error.status === 0 || error.status === 502 || error.status === 503) return "offline";
    if (error.status === 404 || error.status === 400) return "missing";
    if (error.status === 401 || error.status === 403) return "denied";
  }
  return "failed";
}

const STAT_LIMIT = 100;
const STAT_CONCURRENCY = 6;

/**
 * Recent and tag lists name paths only: stat the first 100 (6 at a time) for type, size and date.
 * A path that no longer exists stays listed, marked missing (tags and recents outlive moves).
 */
async function withStats(rows: FileRowData[]): Promise<FileRowData[]> {
  const out = [...rows];
  let next = 0;
  const worker = async () => {
    while (next < Math.min(out.length, STAT_LIMIT)) {
      const index = next++;
      const row = out[index]!;
      try {
        const stat = await filesApi.stat(row.path);
        out[index] = { ...row, type: stat.type, ...(stat.size !== undefined && stat.type === "file" ? { size: stat.size } : {}), ...(stat.modified ? { modified: stat.modified } : {}) };
      } catch (error: unknown) {
        if (error instanceof FilesApiError && error.status === 404) out[index] = { ...row, missing: true };
        else console.warn("[files] stat failed", error instanceof Error ? error.name : "UnknownError");
      }
    }
  };
  await Promise.all(Array.from({ length: STAT_CONCURRENCY }, worker));
  return out;
}

async function load(location: FilesLocation, signal: AbortSignal): Promise<{ rows: FileRowData[]; more: boolean }> {
  switch (location.kind) {
    case "folder": {
      const [{ entries, more }, tags] = await Promise.all([
        filesApi.list(location.path, signal),
        filesApi.tags({ dir: location.path }).catch((error: unknown) => {
          console.warn("[files] tags unavailable", error instanceof Error ? error.name : "UnknownError");
          return { tags: [], truncated: false };
        }),
      ]);
      const tagByPath = new Map(tags.tags.map((tag) => [tag.path, tag.tag] as const));
      const rows = sortEntries(entries).map((entry) => {
        const path = joinPath(location.path, entry.name);
        const tag = tagByPath.get(path);
        return {
          key: path, name: entry.name, path, type: entry.type,
          ...(entry.size !== undefined && entry.type === "file" ? { size: entry.size } : {}),
          ...(entry.modified ? { modified: entry.modified } : {}),
          ...(tag ? { tag } : {}),
        } satisfies FileRowData;
      });
      return { rows, more };
    }
    case "recent": {
      const { recents } = await filesApi.recents();
      return { rows: await withStats(recents.map((recent) => ({ key: recent.path, name: baseName(recent.path), path: recent.path, type: "file" as const, openedAt: recent.openedAt, modified: recent.openedAt }))), more: false };
    }
    case "trash": {
      const { entries } = await filesApi.trash();
      return {
        rows: entries.map((entry) => ({
          key: entry.trashPath, name: entry.name, path: entry.originalPath, type: entry.type, modified: entry.deletedAt, trash: entry,
          ...(entry.size !== undefined ? { size: entry.size } : {}),
        })),
        more: false,
      };
    }
    case "tag": {
      const { tags } = await filesApi.tags({ tag: location.tag });
      return { rows: await withStats(tags.map((tag) => ({ key: tag.path, name: baseName(tag.path), path: tag.path, type: "file" as const, tag: tag.tag }))), more: false };
    }
    default:
      return { rows: [], more: false };
  }
}

/** Rows for a location; `reload` bumps refetch after a mutation. Stale replies are dropped. */
export function useRows(location: FilesLocation, reload: number): RowsState {
  const [state, setState] = useState<RowsState>({ status: "loading", rows: [] });
  const key = JSON.stringify(location);
  useEffect(() => {
    const controller = new AbortController();
    setState((previous) => ({ status: "loading", rows: previous.rows }));
    load(location, controller.signal).then(
      (result) => { if (!controller.signal.aborted) setState({ status: "ready", ...result }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[files] load failed", location.kind, error instanceof Error ? error.name : "UnknownError");
        setState({ status: "error", rows: [], code: errorCode(error) });
      },
    );
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` captures the location by value
  }, [key, reload]);
  return state;
}
