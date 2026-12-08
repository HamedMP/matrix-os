import { useMemo, useState, type UIEvent } from "react";
import { ChevronDown, ChevronRight, FileText, Folder } from "lucide-react";
import type { BrainFolderState } from "./brain-store.js";
import { flattenVaultRows, visibleRange, type VaultRow } from "./vault-rows.js";

export const VAULT_ROW_HEIGHT = 28;

export interface VaultTreeProps {
  folders: Readonly<Record<string, BrainFolderState>>;
  expanded: readonly string[];
  selectedPath: string | null;
  onToggleFolder(path: string): void;
  onOpenNote(path: string): void;
  onLoadMore(dir: string): void;
  onRetry(dir: string): void;
}

/** The vault tree, windowed so 10k rows scroll at 60 fps. */
export function VaultTree(props: VaultTreeProps) {
  const { folders, expanded, selectedPath } = props;
  const rows = useMemo(() => flattenVaultRows(folders, expanded), [folders, expanded]);
  const [viewport, setViewport] = useState({ top: 0, height: 1200 });
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const target = event.currentTarget;
    setViewport({ top: target.scrollTop, height: target.clientHeight || 1200 });
  };
  const { start, end } = visibleRange(viewport.top, viewport.height, VAULT_ROW_HEIGHT, rows.length);
  return (
    <div className="mxb-tree" onScroll={onScroll} role="tree" aria-label="Vault">
      <div style={{ height: rows.length * VAULT_ROW_HEIGHT, position: "relative" }}>
        {rows.slice(start, end).map((row, offset) => (
          <div key={row.key} className="mxb-tree__slot" style={{ top: (start + offset) * VAULT_ROW_HEIGHT, height: VAULT_ROW_HEIGHT }}>
            <VaultTreeRow row={row} selected={row.kind === "entry" && row.entry.path === selectedPath} {...props} />
          </div>
        ))}
      </div>
    </div>
  );
}

function VaultTreeRow({ row, selected, onToggleFolder, onOpenNote, onLoadMore, onRetry }: VaultTreeProps & { row: VaultRow; selected: boolean }) {
  const indent = { paddingLeft: 8 + row.depth * 14 };
  if (row.kind === "loading") return <div className="mxb-tree__note" style={indent}>Loading…</div>;
  if (row.kind === "error") {
    return (
      <button type="button" className="mxb-tree__row mxb-tree__row--error" style={indent} onClick={() => onRetry(row.dir)}>
        {row.message} · Retry
      </button>
    );
  }
  if (row.kind === "more") {
    return <button type="button" className="mxb-tree__row mxb-tree__row--more" style={indent} onClick={() => onLoadMore(row.dir)}>Show more</button>;
  }
  const { entry } = row;
  if (entry.kind === "folder") {
    const Chevron = row.expanded ? ChevronDown : ChevronRight;
    return (
      <button type="button" role="treeitem" aria-expanded={row.expanded} className="mxb-tree__row" style={indent} onClick={() => onToggleFolder(entry.path)}>
        <Chevron size={14} aria-hidden="true" className="mxb-tree__chevron" />
        <Folder size={14} aria-hidden="true" className="mxb-tree__icon" />
        <span className="mxb-tree__label">{entry.name}</span>
        {entry.noteCount !== undefined && <span className="mxb-tree__count" aria-label={`${entry.noteCount} notes`}>{entry.noteCount}</span>}
      </button>
    );
  }
  return (
    <button type="button" role="treeitem" aria-selected={selected} className={`mxb-tree__row${selected ? " mxb-tree__row--selected" : ""}`}
      style={{ paddingLeft: 8 + row.depth * 14 + 14 }} onClick={() => onOpenNote(entry.path)}>
      <FileText size={14} aria-hidden="true" className="mxb-tree__icon" />
      <span className="mxb-tree__label">{entry.name.replace(/\.md$/i, "")}</span>
    </button>
  );
}
