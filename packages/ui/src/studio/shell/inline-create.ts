/**
 * Inline create, no modal (Figma 99.2 `3613:967`; Hamed 14:4x: projects are folders). "+ New" on a computer or folder
 * adds one editable sidebar row there: a mode picker and an input. ↵ submits, Esc cancels (focus returns to the "+").
 * Each mode is a spec its owner supplies; the row only renders it. fid-shell owns the row and the New… entries;
 * fid-team supplies the `git-url` mode (Open folder… › From a Git URL); hosts supply the others from their own paths.
 */
export type InlineCreateModeId = "space" | "folder" | "terminal" | "chat" | "agent" | "git-url";

/** Where the row was opened: the place its "+" belongs to. */
export interface InlineCreatePlace {
  computerId: string;
  /** Home-relative parent folder ("" = home), e.g. "code". */
  parentFolder: string;
}

export type InlineCreateResult =
  | { ok: true; /** Home-relative folder the item now lives in, when the mode made or chose one. */ folder?: string }
  /** `error` is app copy shown in the row (already safe; never a server message). */
  | { ok: false; error: string };

export interface InlineCreateMode {
  id: InlineCreateModeId;
  /** Picker label ("Folder", "Terminal", "Chat", "Agent"); `git-url` is reached from Open folder… and hides the picker. */
  label: string;
  /** Input placeholder, e.g. "~/code/new-folder" or "github.com/owner/repo". */
  placeholder: (place: InlineCreatePlace) => string;
  /** Prefix shown before the input (e.g. "~/code/"), or none. */
  prefix?: (place: InlineCreatePlace) => string | undefined;
  /** App-copy error for the current value, or null when ↵ may submit. Called on submit and after the first failed one. */
  validate?: (value: string, place: InlineCreatePlace) => string | null;
  /** Row text while `submit` runs ("Creating…", "Cloning…"). */
  busyLabel: string;
  submit: (value: string, place: InlineCreatePlace, signal: AbortSignal) => Promise<InlineCreateResult>;
}

/** What a host hands the sidebar: the modes it can run, in picker order. */
export type InlineCreateModes = readonly InlineCreateMode[];
