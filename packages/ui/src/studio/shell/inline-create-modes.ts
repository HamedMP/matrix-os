import { StudioCreateFolderNameSchema } from "@matrix-os/contracts/studio";
import type { InlineCreateMode, InlineCreatePlace } from "./inline-create.js";

/**
 * Folder naming and idempotency are shared by the picker and an inline create row.
 */

const INVALID_NAME = "Use lowercase letters, digits and dashes, like pantry-ai.";
const FOLDER_FALLBACK = "Couldn't create the folder. Try again.";
const MAX_FOLDER_REQUEST_IDS = 32;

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
  const requestIds = new Map<string, string>();
  const requestId = (name: string, place: InlineCreatePlace) => {
    const key = JSON.stringify([place.computerId, place.parentFolder, name]);
    const existing = requestIds.get(key);
    if (existing) return existing;
    if (requestIds.size >= MAX_FOLDER_REQUEST_IDS) requestIds.delete(requestIds.keys().next().value!);
    const id = `req_folder_${crypto.randomUUID().replaceAll("-", "")}`;
    requestIds.set(key, id);
    return id;
  };
  const prefix = (place: InlineCreatePlace) => {
    const parent = place.parentFolder || deps.homeParent;
    return parent ? `~/${parent}/` : "~/";
  };
  return {
    id: "folder",
    label: "Folder",
    placeholder: () => "new-folder",
    prefix,
    validate: (value) => (StudioCreateFolderNameSchema.safeParse(value.trim()).success ? null : INVALID_NAME),
    busyLabel: "Creating…",
    async submit(value, place, signal) {
      if (signal.aborted) return { ok: false, error: FOLDER_FALLBACK };
      const name = value.trim();
      if (!StudioCreateFolderNameSchema.safeParse(name).success) return { ok: false, error: INVALID_NAME };
      const id = requestId(name, place);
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
