import { Monitor, Plus, Search } from "lucide-react";
import type { BrainIndexState } from "@matrix-os/contracts/brain";
import type { BrainConnection, BrainFolderState } from "./brain-store.js";
import { VaultTree } from "./VaultTree.js";
import { formatAgo } from "./brain-format.js";

export interface BrainSidebarProps {
  folders: Readonly<Record<string, BrainFolderState>>;
  expanded: readonly string[];
  selectedPath: string | null;
  computerName: string;
  noteCount: number | null;
  connection: BrainConnection;
  lastSyncAt: string | null;
  nowMs: number;
  creating: boolean;
  index: BrainIndexState | null;
  searchActive: boolean;
  onSearch(): void;
  onNewNote(): void;
  onToggleFolder(path: string): void;
  onOpenNote(path: string): void;
  onLoadMore(dir: string): void;
  onRetry(dir: string): void;
}

function indexLabel(index: BrainIndexState | null): string {
  if (!index || index.mode === "off") return "";
  const parts = [`Indexed ${index.indexed} ${index.indexed === 1 ? "note" : "notes"}`];
  if (index.mode === "polling") parts.push("Polling (watch limit reached)");
  if (index.limitReached) parts.push("Index limit reached");
  return parts.join(" · ");
}

function syncLabel(connection: BrainConnection, lastSyncAt: string | null, nowMs: number): string {
  if (connection === "offline") return lastSyncAt ? `offline · last synced ${formatAgo(lastSyncAt, nowMs)}` : "offline";
  if (connection === "reconnecting") return "reconnecting…";
  if (connection === "connecting") return "connecting…";
  return lastSyncAt ? `synced ${formatAgo(lastSyncAt, nowMs)}` : "synced";
}

export function BrainSidebar(props: BrainSidebarProps) {
  const { computerName, noteCount, connection, lastSyncAt, nowMs } = props;
  const noteLabel = noteCount === null ? "" : ` · ${noteCount} ${noteCount === 1 ? "note" : "notes"}`;
  return (
    <aside className="mxb-sidebar" aria-label="Brain">
      <nav className="mxb-sidebar__nav" aria-label="Brain views">
        <button type="button" className={`mxb-nav${props.searchActive ? " mxb-nav--active" : ""}`} onClick={props.onSearch}
          aria-current={props.searchActive ? "page" : undefined} title="Search your brain (⌘⇧F or /)">
          <Search size={15} aria-hidden="true" />
          <span>Search</span>
          <kbd className="mxb-nav__kbd">/</kbd>
        </button>
      </nav>
      <div className="mxb-sidebar__section">
        <span className="mxb-sidebar__label">Vault · ~/brain</span>
        <button type="button" className="mxb-icon-button" onClick={props.onNewNote} disabled={props.creating} aria-label="New note" title="New note">
          <Plus size={15} aria-hidden="true" />
        </button>
      </div>
      <VaultTree folders={props.folders} expanded={props.expanded} selectedPath={props.selectedPath}
        onToggleFolder={props.onToggleFolder} onOpenNote={props.onOpenNote} onLoadMore={props.onLoadMore} onRetry={props.onRetry} />
      <footer className={`mxb-sidebar__footer mxb-sidebar__footer--${connection}`} role="status">
        <span className="mxb-sidebar__footer-line">
          <Monitor size={13} aria-hidden="true" />
          <span>{computerName}{noteLabel} · {syncLabel(connection, lastSyncAt, nowMs)}</span>
        </span>
        {indexLabel(props.index) && (
          <span className={`mxb-sidebar__footer-line${props.index?.mode === "polling" || props.index?.limitReached ? " mxb-sidebar__footer-line--warn" : ""}`}>
            {indexLabel(props.index)}
          </span>
        )}
      </footer>
    </aside>
  );
}
