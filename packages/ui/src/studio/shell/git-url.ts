import { isHomeRelativeFolderPath } from "@matrix-os/contracts/studio";
import type { InlineCreateMode, InlineCreatePlace } from "./inline-create.js";

const OWNER_REPO = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\/?$/;
const INVALID = "Use a GitHub link like github.com/owner/repo.";
const FALLBACK = "Couldn't clone the repository. Try again.";

/** "github.com/o/r", "https://github.com/o/r.git", "o/r" → "https://github.com/o/r"; anything else → null. */
export function normalizeGitHubRepo(input: string): string | null {
  const trimmed = input.trim().replace(/^https?:\/\//i, "").replace(/^(www\.)?github\.com\//i, "");
  const match = OWNER_REPO.exec(trimmed);
  if (!match || match[2] === "." || match[2] === "..") return null;
  return `https://github.com/${match[1]}/${match[2]}`;
}

/** The folder a name gets on disk: lowercase letters, digits and dashes, at most 63 (the gateway's slug rule). */
export function projectFolderName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);
}

/** Host copy is shown only when it is short; anything else falls back (the host logs the real error). */
export function safeCloneMessage(message: string, fallback = FALLBACK): string {
  const text = message.trim();
  return text.length > 0 && text.length <= 160 ? text : fallback;
}

/** WS-4's stable `POST /api/projects/clone-folder` error codes, as app copy (never the server's message). */
const CLONE_FOLDER_ERRORS: Readonly<Record<string, string>> = {
  folder_conflict: "A folder with that name already exists there.",
  invalid_parent: "That folder isn't available. Pick a folder in your home.",
  invalid_repository_url: "That doesn't look like a GitHub repository link.",
  invalid_folder_name: "That repository name can't be a folder name here.",
  request_conflict: "Something changed since you started. Try again.",
  clone_failed: "Couldn't clone the repository. Check the link and your GitHub login, then try again.",
};

export function cloneFolderErrorMessage(code: string | null): string {
  return (code && Object.hasOwn(CLONE_FOLDER_ERRORS, code) ? CLONE_FOLDER_ERRORS[code] : undefined) ?? FALLBACK;
}

/**
 * The gateway's folder reply, accepted only as a canonical, non-empty home-relative path. The rule is the contracts'
 * `isHomeRelativeFolderPath` (also used by `__folder__` tab params), so the two can't drift.
 */
export function safeHomeRelativeFolder(folder: string): string | null {
  return folder !== "" && isHomeRelativeFolderPath(folder) ? folder : null;
}

const MAX_REQUEST_IDS = 32;

/**
 * Idempotency ids for clone-folder: the same id for unchanged input (a retry replays the gateway's result) and a new id
 * when the link, name, computer or parent changes (no request_conflict). Bounded, oldest out.
 */
export function createCloneRequestIds(prefix: string): (input: GitUrlCloneInput) => string {
  const ids = new Map<string, string>();
  return (input) => {
    const key = [input.computerId, input.parentFolder, input.name, input.url].join("\n");
    const known = ids.get(key);
    if (known) return known;
    const id = `${prefix}${crypto.randomUUID().replaceAll("-", "")}`;
    if (ids.size >= MAX_REQUEST_IDS) ids.delete(ids.keys().next().value!);
    ids.set(key, id);
    return id;
  };
}

export interface GitUrlCloneInput {
  /** Always `https://github.com/<owner>/<repo>`. */
  url: string;
  /** New folder name, from the repo (`projectFolderName`). */
  name: string;
  computerId: InlineCreatePlace["computerId"];
  /** Home-relative parent the row was opened in ("" = home). */
  parentFolder: InlineCreatePlace["parentFolder"];
}

export interface GitUrlInlineModeDeps {
  /**
   * The host's clone path: clone into a new folder `<parentFolder>/<name>` on `computerId` and return the computer's
   * home-relative folder (WS-4: no projectId; runs, terminals and chats resolve the folder later). `message` is app copy.
   */
  clone(input: GitUrlCloneInput, signal: AbortSignal): Promise<{ ok: true; folder: string } | { ok: false; message: string }>;
}

/**
 * "Open folder… › From a Git URL" (Hamed 14:4x: projects are folders, no modal): the `git-url` mode of fid-shell's inline
 * create row. The row renders the input, Enter/Esc, the busy state and the error; this mode validates and clones.
 */
export function createGitUrlInlineMode(deps: GitUrlInlineModeDeps): InlineCreateMode {
  return {
    id: "git-url",
    label: "From a Git URL",
    placeholder: () => "github.com/owner/repo",
    validate: (value) => (normalizeGitHubRepo(value) ? null : INVALID),
    busyLabel: "Cloning…",
    async submit(value, place, signal) {
      const url = normalizeGitHubRepo(value);
      if (!url) return { ok: false, error: INVALID };
      if (signal.aborted) return { ok: false, error: "Cancelled." };
      const name = projectFolderName(url.slice(url.lastIndexOf("/") + 1));
      try {
        const result = await deps.clone({ url, name, computerId: place.computerId, parentFolder: place.parentFolder }, signal);
        return result.ok ? { ok: true, folder: result.folder } : { ok: false, error: safeCloneMessage(result.message) };
      } catch (error: unknown) {
        console.warn("[studio] clone from a Git URL failed:", error instanceof Error ? error.name : "UnknownError");
        return { ok: false, error: FALLBACK };
      }
    },
  };
}
