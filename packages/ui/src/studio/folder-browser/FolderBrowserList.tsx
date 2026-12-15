import { useId, useState, type KeyboardEvent, type Ref } from "react";
import { ChevronRight, Folder, GitBranch } from "lucide-react";
import { isHomeRelativeFolderPath } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { folderChild, folderDisplayPath } from "./folder-browser-directory.js";
import type { FolderListing } from "./folder-browser-directory.js";
import type { StudioFolderBrowserBinding } from "./folder-browser-host.js";

interface FolderRow {
  id: string;
  name: string;
  path: string;
  detail?: string;
  branch?: string;
  existing?: boolean;
}

interface FolderBrowserListProps {
  listing: FolderListing;
  listRef: Ref<HTMLDivElement>;
  binding: StudioFolderBrowserBinding;
  selected: string | null;
  busy: boolean;
  onSelect(path: string | null): void;
  onBrowse(path: string): void;
  onUp(): void;
  onMore(cursor: string): void;
}

const EXISTING_PROJECT_LABEL = "Existing project";

export function FolderBrowserList({ listing, listRef, binding, selected, busy, onSelect, onBrowse, onUp, onMore }: FolderBrowserListProps) {
  const groupId = useId();
  const [filter, setFilter] = useState("");
  const folders: FolderRow[] = listing.entries.flatMap((entry, index) => {
    const path = folderChild(listing.path, entry.name);
    return entry.isDir && isHomeRelativeFolderPath(path) ? [{
      id: `${groupId}-d${index}`, name: entry.name, path, detail: entry.isGitRepo ? "Git repository" : undefined, branch: entry.branch,
    }] : [];
  });
  const shortcuts: FolderRow[] = [];
  const projectFolders = (binding.existingProjects ?? []).slice(0, 12).map((row) => ({ ...row, existing: true }));
  for (const row of [...projectFolders, ...(binding.recentFolders ?? []).slice(0, 12)]) {
    if (!isHomeRelativeFolderPath(row.path) || shortcuts.some(({ path }) => path === row.path)) continue;
    shortcuts.push({
      id: `${groupId}-s${shortcuts.length}`, name: row.label, path: row.path,
      detail: folderDisplayPath(row.path), existing: "existing" in row,
      branch: folders.find(({ path }) => path === row.path)?.branch,
    });
  }
  const needle = filter.toLocaleLowerCase();
  const matches = (row: FolderRow) => row.name.toLocaleLowerCase().includes(needle);
  const shownShortcuts = shortcuts.filter(matches);
  const shownFolders = folders.filter((row) => matches(row) && !shownShortcuts.some(({ path }) => path === row.path));
  const visible = [...shownShortcuts, ...shownFolders];
  const selectedIndex = selected === null ? -1 : visible.findIndex((row) => row.path === selected);
  const selectedRow = visible[selectedIndex];

  function keydown(event: KeyboardEvent<HTMLDivElement>) {
    if (busy || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const last = visible.length - 1;
      const next = event.key === "ArrowDown" ? Math.min(last, selectedIndex + 1) : selectedIndex < 0 ? last : Math.max(0, selectedIndex - 1);
      const row = visible[next];
      onSelect(row?.path ?? null);
      if (row) document.getElementById(row.id)?.scrollIntoView?.({ block: "nearest" });
    } else if ((event.key === "Enter" || event.key === "ArrowRight") && selectedRow) {
      event.preventDefault();
      onBrowse(selectedRow.path);
    } else if (event.key === "Backspace" && filter) {
      event.preventDefault();
      setFilter((value) => value.slice(0, -1));
      onSelect(null);
    } else if (event.key === "Backspace" || event.key === "ArrowLeft") {
      event.preventDefault();
      onUp();
    } else if (event.key.length === 1) {
      event.preventDefault();
      setFilter((value) => (value + event.key).slice(0, 128));
      onSelect(null);
    }
  }

  const renderRow = (row: FolderRow) => (
    <button id={row.id} key={row.id} type="button" className="st-folder-browser-row" role="option"
      aria-label={row.name}
      aria-description={[row.detail, row.existing && EXISTING_PROJECT_LABEL, row.branch && `Branch ${row.branch}`].filter(Boolean).join(", ") || undefined}
      aria-selected={row.path === selected && row.id === selectedRow?.id} tabIndex={-1} disabled={busy}
      onClick={(event) => {
        event.currentTarget.closest<HTMLElement>('[role="listbox"]')?.focus({ preventScroll: true });
        if (event.target instanceof Element && event.target.closest("[data-folder-browse]")) onBrowse(row.path);
        else onSelect(row.path);
      }}
      onDoubleClick={(event) => {
        if (event.target instanceof Element && !event.target.closest("[data-folder-browse]")) onBrowse(row.path);
      }}
    >
      <Folder aria-hidden size={16} />
      <span className="st-folder-browser-row-name">{row.name}</span>
      <span className="st-folder-browser-row-detail">{row.detail}</span>
      <span className="st-folder-browser-row-detail">{row.existing ? EXISTING_PROJECT_LABEL : null}</span>
      <span className="st-folder-browser-branch">{row.branch ? <><GitBranch aria-hidden size={14} />{row.branch}</> : null}</span>
      <span className="st-folder-browser-row-disclosure" aria-hidden data-folder-browse><ChevronRight size={14} /></span>
    </button>
  );

  return (
    <div className="st-folder-browser-results">
      {filter ? <div className="st-folder-browser-filter">
        <span>Filter: {filter}</span>
        <Button type="button" tone="studio" variant="ghost" size="sm" onClick={() => { setFilter(""); onSelect(null); }}>Clear filter</Button>
      </div> : null}
      <div ref={listRef} role="listbox" aria-label="Folders" className="st-folder-browser-list" tabIndex={0}
        aria-activedescendant={selectedRow?.id} onKeyDown={keydown}>
        {shownShortcuts.length ? <div role="group" aria-label="Recent and existing projects">
          <div className="st-folder-browser-group" aria-hidden>Recent and existing projects</div>
          {shownShortcuts.map(renderRow)}
        </div> : null}
        {shownFolders.length ? <div role="group" aria-label="Directory folders">
          <div className="st-folder-browser-group" aria-hidden>Folders</div>
          {shownFolders.map(renderRow)}
        </div> : null}
      </div>
      {(filter ? visible.length === 0 : folders.length === 0)
        ? <p className="st-folder-browser-empty" role="status">{filter ? "No folders match the filter." : "No folders here."}</p> : null}
      {listing.truncated ? <div className="st-folder-browser-truncated">
        <span>This list is limited. Enter a path to go directly to a folder.</span>
        {listing.nextCursor ? <Button type="button" tone="studio" variant="outline" size="sm" disabled={busy}
          onClick={() => { if (listing.nextCursor) onMore(listing.nextCursor); }}>More folders</Button> : null}
      </div> : null}
    </div>
  );
}
