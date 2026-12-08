import { relative, resolve, sep } from "node:path";
import { resolveWithinHome } from "../path-security.js";

/**
 * Renames and moves that committed on disk, reported by the gateway routes that
 * made them, so path-keyed metadata (tags, Recent files) follows every rename
 * and not only the one the Files window makes.
 *
 * The file routes are mounted before the WS-9 module exists, so they report to
 * `notifyFilesMoved` and the module attaches its listener when it starts.
 */
export interface FileMove {
  /** Home-relative paths with `/` separators. */
  from: string;
  to: string;
}
export type FilesMovedListener = (ownerId: string, moves: readonly FileMove[]) => Promise<void>;

let listener: FilesMovedListener | null = null;

/** Attaches the one listener; returns the undo for shutdown. */
export function setFilesMovedListener(next: FilesMovedListener): () => void {
  listener = next;
  return () => { if (listener === next) listener = null; };
}

/**
 * Tells the listener. Never throws: the files have already moved, so metadata
 * that fails to follow is logged and the rename stands.
 */
export async function notifyFilesMoved(ownerId: string, moves: readonly FileMove[]): Promise<void> {
  const current = listener;
  if (!current || moves.length === 0) return;
  try {
    await current(ownerId, moves);
  } catch (error: unknown) {
    console.warn("[files] Tags and recents didn't follow a rename:", error instanceof Error ? error.name : "UnknownError");
  }
}

/** A request path as the home-relative form metadata is stored under; null when it is the home itself or outside it. */
export function homeRelativePath(homePath: string, path: string): string | null {
  const full = resolveWithinHome(homePath, path);
  if (!full) return null;
  const rel = relative(resolve(homePath), full).split(sep).join("/");
  return rel && !rel.startsWith("..") ? rel : null;
}
