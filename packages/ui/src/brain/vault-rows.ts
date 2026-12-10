import type { BrainTreeEntry } from "@matrix-os/contracts/brain";
import type { BrainFolderState } from "./brain-store.js";

export type VaultRow =
  | { kind: "entry"; key: string; depth: number; entry: BrainTreeEntry; expanded: boolean }
  | { kind: "loading"; key: string; depth: number }
  | { kind: "error"; key: string; depth: number; dir: string; message: string }
  | { kind: "more"; key: string; depth: number; dir: string };

const MAX_DEPTH = 32;

/** Flattens the loaded, expanded folders into the rows the windowed tree renders. */
export function flattenVaultRows(
  folders: Readonly<Record<string, BrainFolderState>>,
  expanded: readonly string[],
): VaultRow[] {
  const open = new Set(expanded);
  const rows: VaultRow[] = [];
  const walk = (dir: string, depth: number) => {
    const folder = folders[dir];
    if (!folder) {
      rows.push({ kind: "loading", key: `loading:${dir}`, depth });
      return;
    }
    for (const entry of folder.entries) {
      const isOpen = entry.kind === "folder" && open.has(entry.path);
      rows.push({ kind: "entry", key: `${entry.kind}:${entry.path}`, depth, entry, expanded: isOpen });
      if (isOpen && depth < MAX_DEPTH) walk(entry.path, depth + 1);
    }
    if (folder.error) rows.push({ kind: "error", key: `error:${dir}`, depth, dir, message: folder.error });
    else if (folder.loading) rows.push({ kind: "loading", key: `loading:${dir}`, depth });
    else if (folder.nextCursor) rows.push({ kind: "more", key: `more:${dir}`, depth, dir });
  };
  walk("", 0);
  return rows;
}

/** Which rows a viewport shows, with overscan. */
export function visibleRange(scrollTop: number, viewportHeight: number, rowHeight: number, total: number, overscan = 8) {
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const end = Math.min(total, Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan);
  return { start, end };
}
