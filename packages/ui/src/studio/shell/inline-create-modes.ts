import { createCloneRequestIds } from "./git-url.js";
import type { InlineCreateMode, InlineCreatePlace } from "./inline-create.js";

/**
 * The inline create row's Folder and Terminal modes (slice 1d; contract inline-create.ts). The modes own validation,
 * idempotency and app copy; hosts supply only the request through their adapters (Web: `/api/projects/mkdir` and a
 * terminal tab in the folder; Electron: the same routes through the row's computer client).
 */

/** The gateway's folder-name rule (`/api/projects/mkdir`). */
const FOLDER_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const INVALID_NAME = "Use lowercase letters, digits and dashes, like pantry-ai.";
const FOLDER_FALLBACK = "Couldn't create the folder. Try again.";

/** `/api/projects/mkdir`'s stable error codes (and a host's own "offline"), as app copy. */
const FOLDER_ERRORS: Readonly<Record<string, string>> = {
  folder_conflict: "A folder with that name already exists there.",
  invalid_parent: "That folder isn't available. Pick a folder in your home.",
  invalid_folder_name: INVALID_NAME,
  request_conflict: "Something changed since you started. Try again.",
  offline: "Couldn't reach that computer. Check the connection and try again.",
  /** A host that can only reach some computers (Web: its own). */
  other_computer: "Folders can't be made on that computer from here yet.",
};

export function folderCreateErrorMessage(code: string | null): string {
  return (code && Object.hasOwn(FOLDER_ERRORS, code) ? FOLDER_ERRORS[code] : undefined) ?? FOLDER_FALLBACK;
}

export interface FolderModeDeps {
  /** Where a folder made at the computer's home lands, when the route has a default parent ("projects"). */
  homeParent?: string;
  /** Exclusive create of `<parentFolder>/<name>` on the computer; `code` is the route's error code (null = unknown). */
  mkdir(input: { computerId: string; parentFolder: string; name: string; requestId: string }, signal: AbortSignal): Promise<{ ok: true; folder: string } | { ok: false; code: string | null }>;
  /** After a create: the new home-relative folder on its computer (hosts open its folder page). */
  onCreated?(created: { computerId: string; folder: string }): void;
}

/** "New folder" (Figma 99.2): a folder name typed after the place's prefix ("~/code/"), ↵ creates it on that computer. */
export function createFolderInlineMode(deps: FolderModeDeps): InlineCreateMode {
  const requestId = createCloneRequestIds("req_folder_");
  const prefix = (place: InlineCreatePlace) => {
    const parent = place.parentFolder || deps.homeParent;
    return parent ? `~/${parent}/` : "~/";
  };
  return {
    id: "folder",
    label: "Folder",
    placeholder: () => "new-folder",
    prefix,
    validate: (value) => (FOLDER_NAME.test(value.trim()) ? null : INVALID_NAME),
    busyLabel: "Creating…",
    async submit(value, place, signal) {
      if (signal.aborted) return { ok: false, error: FOLDER_FALLBACK };
      const name = value.trim();
      if (!FOLDER_NAME.test(name)) return { ok: false, error: INVALID_NAME };
      const id = requestId({ url: "mkdir", name, computerId: place.computerId, parentFolder: place.parentFolder });
      try {
        const result = await deps.mkdir({ computerId: place.computerId, parentFolder: place.parentFolder, name, requestId: id }, signal);
        if (!result.ok) return { ok: false, error: folderCreateErrorMessage(result.code) };
        if (signal.aborted) return { ok: false, error: FOLDER_FALLBACK };
        deps.onCreated?.({ computerId: place.computerId, folder: result.folder });
        return { ok: true, folder: result.folder };
      } catch (error: unknown) {
        console.warn("[studio] new folder failed:", error instanceof Error ? error.name : "UnknownError");
        return { ok: false, error: FOLDER_FALLBACK };
      }
    },
  };
}

export interface TerminalModeDeps {
  /** Starts a terminal in `folder` (home-relative) on the computer, named `name` (empty: the host's default) and shows it. */
  open(input: { computerId: string; folder: string; name: string }, signal: AbortSignal): Promise<boolean>;
  /** App copy when it could not start; "Couldn't start a terminal there. Try again." when absent. */
  failure?: string;
}

const TERMINAL_FALLBACK = "Couldn't start a terminal there. Try again.";

/** "Terminal" in the picker: start one in the place's folder; the typed name is optional. */
export function createTerminalInlineMode(deps: TerminalModeDeps): InlineCreateMode {
  const failure = deps.failure ?? TERMINAL_FALLBACK;
  return {
    id: "terminal",
    label: "Terminal",
    placeholder: () => "terminal name (optional)",
    validate: (value) => (value.trim().length <= 120 ? null : "Use a shorter name."),
    busyLabel: "Starting…",
    async submit(value, place, signal) {
      try {
        const started = await deps.open({ computerId: place.computerId, folder: place.parentFolder, name: value.trim() }, signal);
        return started ? { ok: true, folder: place.parentFolder } : { ok: false, error: failure };
      } catch (error: unknown) {
        console.warn("[studio] new terminal in folder failed:", error instanceof Error ? error.name : "UnknownError");
        return { ok: false, error: failure };
      }
    },
  };
}
