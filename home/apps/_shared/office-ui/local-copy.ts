// A file opened from this computer becomes a Matrix file, the way an upload
// to a drive does: the app checks that it can open the bytes, writes them
// unchanged to Documents/<name> without overwriting anything, and opens that
// copy by its path. When the copy cannot be written the file opens in memory
// only, as before, and the owner is told the copy was not saved.

import type { ToastOptions } from "./Toast";

/** Home folder that copies of local files go to. */
export const LOCAL_COPY_FOLDER = "Documents";
/** Names tried (`a.csv`, `a (2).csv`, ...) before the copy gives up. */
export const MAX_LOCAL_COPY_ATTEMPTS = 20;
/** Longest copy name, leaving room for a " (20)" suffix within the bridge limits. */
const MAX_COPY_NAME = 200;
const FALLBACK_NAME = "Untitled";

/** The part of `window.MatrixOS.files` the copy uses. */
export interface LocalCopyFiles {
  write(path: string, bytes: Uint8Array, options: { ifVersion: string | null; createParents?: boolean }): Promise<unknown>;
}

function splitExtension(name: string): [string, string] {
  const at = name.lastIndexOf(".");
  return at <= 0 ? [name, ""] : [name.slice(0, at), name.slice(at)];
}

/** A plain file name the files bridge accepts: no folders, control characters or NUL; not `.` or `..`; at most 200 characters. */
export function localCopyName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (clean === "" || clean === "." || clean === "..") return FALLBACK_NAME;
  if (clean.length <= MAX_COPY_NAME) return clean;
  const [stem, extension] = splitExtension(clean);
  // An extension too long to keep is part of the name.
  if (extension.length >= MAX_COPY_NAME / 2) return clean.slice(0, MAX_COPY_NAME);
  return `${stem.slice(0, MAX_COPY_NAME - extension.length).trimEnd()}${extension}`;
}

/** The nth name for a copy: `Budget.xlsx`, then `Budget (2).xlsx`, `Budget (3).xlsx`. */
export function numberedName(name: string, n: number): string {
  if (n <= 1) return name;
  const [stem, extension] = splitExtension(name);
  return `${stem} (${n})${extension}`;
}

function isTakenName(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "version_conflict";
}

export type LocalCopyResult = { status: "saved"; path: string } | { status: "failed"; error: unknown };

/**
 * Writes `bytes` unchanged to `Documents/<name>`, create-only. A taken name
 * moves on to the next numbered one, at most `MAX_LOCAL_COPY_ATTEMPTS`
 * times; an existing file is never replaced. Any other failure stops at once.
 */
export async function saveLocalCopy(files: LocalCopyFiles, name: string, bytes: Uint8Array): Promise<LocalCopyResult> {
  const plain = localCopyName(name);
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= MAX_LOCAL_COPY_ATTEMPTS; attempt++) {
    const path = `${LOCAL_COPY_FOLDER}/${numberedName(plain, attempt)}`;
    try {
      await files.write(path, bytes, { ifVersion: null, createParents: true });
      return { status: "saved", path };
    } catch (error: unknown) {
      if (!isTakenName(error)) return { status: "failed", error };
      lastError = error;
    }
  }
  return { status: "failed", error: lastError };
}

/**
 * How the app's open of the saved copy ended. `kept`: the current document
 * stays, because the owner was asked about its unsaved edits or kept it;
 * `superseded`: a newer action took the window. Neither is a failure, so
 * neither falls back to the in-memory open.
 */
export type OpenPathResult = "opened" | "failed" | "kept" | "superseded";

export interface ImportLocalFileSteps {
  /**
   * Registers this import as the newest action, before any wait. The returned
   * function stays true until the owner starts another action (another open,
   * a new document, Home); then the import gives way and opens nothing.
   */
  claim(): () => boolean;
  /** Resolves when the app's engine opens these bytes; rejects when it refuses them. Nothing is shown. */
  check(file: { name: string; bytes: Uint8Array }): Promise<void>;
  /** The app's normal open of a Matrix file, which records it in the recent list. Shows no error of its own for `failed`. */
  openPath(path: string): Promise<OpenPathResult>;
  /** The in-memory open of a local file: the fallback, and how a refused file reports why. */
  openLocal(file: { name: string; bytes: Uint8Array }): Promise<void> | void;
  notify(toast: ToastOptions): void;
  /** Receives the real failure for the console; it is never shown. */
  log(message: string, error: unknown): void;
}

/**
 * `matrix`: the copy opened by path; `local`: opened in memory; `refused`: the
 * app cannot open the file; `kept`: the current document stayed (see
 * {@link OpenPathResult}); `superseded`: a newer action took over.
 */
export type ImportOutcome = "matrix" | "local" | "refused" | "kept" | "superseded";

/**
 * Opens a file from this computer as a Matrix file: checks it, saves a copy
 * to `Documents`, then opens the copy by its path. A file the app cannot
 * open writes nothing and goes to the in-memory open, which shows the app's
 * usual error. When the copy cannot be written, or written but not opened,
 * the checked bytes open in memory and the owner gets a generic notice.
 * Once a newer action has started, the import opens nothing at all.
 */
export async function importLocalFile(files: LocalCopyFiles, file: { name: string; bytes: Uint8Array }, steps: ImportLocalFileSteps): Promise<ImportOutcome> {
  const current = steps.claim();
  try {
    await steps.check(file);
  } catch (error: unknown) {
    steps.log("local file refused before saving a copy", error);
    if (!current()) return "superseded";
    await steps.openLocal(file);
    return "refused";
  }
  if (!current()) return "superseded";
  const copy = await saveLocalCopy(files, file.name, file.bytes);
  if (copy.status === "failed") {
    steps.log("saving a copy of a local file failed", copy.error);
    if (!current()) return "superseded";
    steps.notify({ title: "The copy could not be saved to Matrix", description: "The file is open from this computer only. Use Save a copy to Matrix to keep it.", tone: "warning" });
    await steps.openLocal(file);
    return "local";
  }
  // The copy exists whatever happens next: say where it is.
  steps.notify({ title: `Saved a copy to ${copy.path}`, tone: "success" });
  if (!current()) return "superseded";
  const opened = await steps.openPath(copy.path);
  if (opened === "opened") return "matrix";
  if (opened !== "failed") return opened;
  if (!current()) return "superseded";
  steps.notify({ title: "The copy could not be opened", description: "The file is open from this computer only. Its copy stays in Documents.", tone: "warning" });
  await steps.openLocal(file);
  return "local";
}
