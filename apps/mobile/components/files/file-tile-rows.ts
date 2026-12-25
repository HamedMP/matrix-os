import type { FileEntry } from "@/lib/requests";

const TILES_PER_ROW = 3;

export interface FileTileRowData {
  key: string;
  index: number;
  tiles: FileEntry[];
}

/** A folder's files and folders in rows, for a list that draws only the rows near the screen. */
export function fileTileRows(entries: readonly FileEntry[]): FileTileRowData[] {
  return Array.from({ length: Math.ceil(entries.length / TILES_PER_ROW) }, (_, index) => ({
    key: `tiles-${index}`,
    index,
    tiles: entries.slice(index * TILES_PER_ROW, (index + 1) * TILES_PER_ROW),
  }));
}
