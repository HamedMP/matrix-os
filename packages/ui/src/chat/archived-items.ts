/**
 * L11.1 Archived (Figma `3186:145936`): one list of archived chats, sessions and projects.
 * Each kind's owner feeds it through an ArchivedSource: chats from WS-5, sessions from WS-1/WS-4 and projects from WS-15.
 * The Studio page merges the sources, newest first.
 */
export type ArchivedKind = "chat" | "session" | "project";

export interface ArchivedItem {
  /** Unique within its kind. */
  id: string;
  kind: ArchivedKind;
  name: string;
  /** Where it lived, e.g. a project or computer name; shown as "<Kind> · <place>". */
  place: string;
  /** ISO 8601 time it was archived. */
  archivedAt: string;
  /** Rejects on failure; the page shows a row-level error and keeps the row. */
  restore(): Promise<void>;
  /** Permanent; the page confirms first. Rejects on failure, keeping the row. */
  deleteForever(): Promise<void>;
  /** A restore or delete is already in flight for this item. */
  busy?: boolean;
}

export interface ArchivedSourceState {
  items: readonly ArchivedItem[];
  loading: boolean;
  /** A short, safe sentence for the owner; never a raw server error. */
  error?: string;
}

export interface ArchivedSource {
  kind: ArchivedKind;
  /** A React hook: the source's archived items, at most ARCHIVED_SOURCE_LIMIT, newest first. */
  useItems(): ArchivedSourceState;
}

/** Each source returns at most this many items; the page shows the newest across sources. */
export const ARCHIVED_SOURCE_LIMIT = 500;

/** Newest first across sources; ties keep a stable kind-then-id order. */
export function mergeArchivedItems(sources: readonly (readonly ArchivedItem[])[]): ArchivedItem[] {
  return sources.flatMap((items) => items.slice(0, ARCHIVED_SOURCE_LIMIT))
    .sort((a, b) => (Date.parse(b.archivedAt) || 0) - (Date.parse(a.archivedAt) || 0)
      || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
}
