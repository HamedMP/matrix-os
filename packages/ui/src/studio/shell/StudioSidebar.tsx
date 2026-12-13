import { useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Laptop, ListFilter, Plus, Server } from "lucide-react";
import { Button } from "../../Button.js";
import { IconButton } from "../primitives/IconButton.js";
import { SidebarSearch } from "../primitives/SidebarSearch.js";
import { STUDIO_KIND_ICONS } from "../icon-map.js";
import type { SidebarRow, TreeComputer } from "../model/session-tree.js";
import { computerMeta, countRunning } from "../model/session-tree.js";
import { clampPaneSplit } from "../model/layout.js";
import { ComputerRow } from "./SidebarRows.js";
import { SectionHeader } from "./SectionHeader.js";
import { SidebarTree, type SidebarTreeProps } from "./SidebarTree.js";
import { EmptyState } from "./EmptyState.js";
import { StudioArchiveEntry } from "./StudioInbox.js";
import type { StudioAttention } from "./studio-attention.js";
import { SidebarScopePane, type StudioSidebarOwnerSpacesProps } from "./SidebarScopePane.js";

/** The top pane scrolls after 6 computer rows (Figma "many computers" `3194:179399`). */
export const TOP_PANE_MAX_ROWS = 6;

export interface StudioSidebarProps extends Omit<SidebarTreeProps, "rows"> {
  computers: readonly TreeComputer[];
  rows: readonly SidebarRow[];
  selection: "all" | string;
  onSelect: (selection: "all" | string) => void;
  signedIn: boolean;
  search: string;
  onSearch: (value: string) => void;
  /** Pane split 0.2–0.8 (fraction for the top pane), remembered by the host. */
  split: number;
  onSplitChange?: (split: number) => void;
  onAddComputer?: () => void;
  onUseThisMac?: () => void;
  onSignIn?: () => void;
  onNew?: () => void;
  computerActions?: (computer: TreeComputer) => ReactNode;
  computerInlineCreate?: (computer: TreeComputer) => ReactNode;
  ownerSpaces?: StudioSidebarOwnerSpacesProps;
  /** Opens the host's folder picker. */
  onAddProject?: () => void;
  attention?: StudioAttention | null;
  archiveSelected?: boolean;
  /** Rendered between the bottom pane header and the tree (setup checklist, banners). */
  notice?: ReactNode;
}

function NoComputers({ onAddComputer, onUseThisMac }: Pick<StudioSidebarProps, "onAddComputer" | "onUseThisMac">) {
  return (
    <>
      <SectionHeader label="Computers" count={0} />
      <EmptyState
        align="start"
        icon={Laptop}
        title="No computers yet"
        description="Connect a computer to run terminals and agents on it."
        actions={(
          <>
            <Button tone="studio" variant="primary" size="sm" onClick={onAddComputer}>Connect a computer</Button>
            {onUseThisMac ? <Button tone="studio" variant="outline" size="sm" onClick={onUseThisMac}>Use This Mac</Button> : null}
          </>
        )}
      />
    </>
  );
}

function ComputersList({ computers, selection, onSelect, computerActions, computerInlineCreate }: Pick<StudioSidebarProps, "computers" | "selection" | "onSelect" | "computerActions" | "computerInlineCreate">) {
  const showAll = computers.length > 1;
  const running = computers.reduce((sum, c) => sum + countRunning(c), 0);
  const scrolls = computers.length + (showAll ? 1 : 0) > TOP_PANE_MAX_ROWS;
  const ids = [...(showAll ? ["all"] : []), ...computers.map((c) => c.id)];
  const current = ids.includes(selection) ? selection : ids[0];
  // Instance-scoped and position-based, so ids like `ssh:host.one` and `ssh:host-one` never share a DOM id.
  const instance = useId();
  const optionId = (id: string) => `${instance}-computer-${ids.indexOf(id)}`;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = ids.indexOf(current ?? "");
    let next = -1;
    if (event.key === "ArrowDown") next = Math.min(ids.length - 1, index + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = ids.length - 1;
    else return;
    event.preventDefault();
    const id = ids[next];
    if (!id) return;
    onSelect(id);
    const list = event.currentTarget;
    requestAnimationFrame(() => list.querySelectorAll<HTMLElement>('[role="option"]')[next]?.focus());
  };
  return (
    <div role="listbox" aria-label="Computers" onKeyDown={onKeyDown} style={{ maxHeight: TOP_PANE_MAX_ROWS * 28, overflowY: scrolls ? "auto" : undefined }}>
      {showAll ? (
        <div id={optionId("all")} role="option" aria-selected={selection === "all"} tabIndex={current === "all" ? 0 : -1} className="st-row" onClick={() => onSelect("all")} onKeyDown={(e) => { if (e.key === "Enter") onSelect("all"); }}>
          <STUDIO_KIND_ICONS.app aria-hidden strokeWidth={1.75} />
          <span className="st-row-label" data-weight="medium">All computers</span>
          <span className="st-row-meta">{running > 0 ? `${running} running` : "idle"}</span>
        </div>
      ) : null}
      {computers.map((computer) => (
        <div key={computer.id} role="presentation">
        <ComputerRow
          id={optionId(computer.id)}
          role="option"
          label={computer.label}
          kind={computer.kind}
          connection={computer.connection}
          meta={computerMeta(computer)}
          stale={computer.stale}
          selected={selection === computer.id || !showAll}
          focused={current === computer.id}
          hoverAction={computerActions?.(computer)}
          onClick={() => onSelect(computer.id)}
          onKeyDown={(event) => { if (event.key === "Enter") onSelect(computer.id); }}
        />
        {computerInlineCreate?.(computer)}
        </div>
      ))}
    </div>
  );
}

function PaneDivider({ container, split, onPreview, onCommit }: { container: RefObject<HTMLDivElement | null>; split: number; onPreview: (split: number | null) => void; onCommit?: (split: number) => void }) {
  const dragging = useRef<number | null>(null);
  const commit = () => { if (dragging.current !== null) onCommit?.(dragging.current); stop(); };
  const stop = () => { dragging.current = null; onPreview(null); };
  return (
    <div
      className="st-pane-divider"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize computers pane"
      aria-valuenow={Math.round(split * 100)}
      tabIndex={0}
      onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const rect = container.current?.getBoundingClientRect();
        if (!rect || rect.height === 0) return;
        const next = clampPaneSplit((event.clientY - rect.top) / rect.height);
        dragging.current = next;
        onPreview(next);
      }}
      onPointerUp={commit}
      onPointerCancel={stop}
      onLostPointerCapture={commit}
      onKeyDown={(event) => {
        if (event.key === "ArrowUp") onCommit?.(clampPaneSplit(split - 0.05));
        if (event.key === "ArrowDown") onCommit?.(clampPaneSplit(split + 0.05));
      }}
    />
  );
}

/**
 * Figma Sidebar board `3097:50985`: two panes. Top: "Computers N", All computers, one row per computer.
 * Bottom: the tree for the selection. Variants: all, one computer (no All row), many (top scrolls),
 * no computers (card), signed out (This Mac and SSH only + "Add a Matrix computer").
 */
export function StudioSidebar({ onAddProject, ...props }: StudioSidebarProps) {
  const { computers, rows, selection, onSelect, signedIn, search, onSearch, split, onSplitChange, onAddComputer, onUseThisMac, onSignIn, onNew, notice, computerActions, computerInlineCreate, ownerSpaces, attention, archiveSelected = false, ...tree } = props;
  const container = useRef<HTMLDivElement | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const archived = attention?.counts?.archivedTotal ?? 0;
  const showWorkspacePanes = computers.length > 0 || (ownerSpaces?.spaces.length ?? 0) > 0 || archived > 0;
  const projects = onAddProject ? (
    <section aria-label="Projects">
      <SectionHeader
        label="Projects"
        labelTag="h2"
        actions={<IconButton icon={Plus} label="Open folder…" onClick={() => onAddProject()} />}
      />
      <p className="st-sidebar-projects-help">Open a folder to make it a project.</p>
    </section>
  ) : null;
  const selected = computers.find((c) => c.id === selection);
  const selectedSpace = ownerSpaces?.spaces.find(({ id }) => id === ownerSpaces.selectedId);
  const query = search.trim().toLowerCase();
  const scopedRows = selectedSpace?.rows.filter((row) => {
    const item = row.type === "chat" ? row.chat : row.session;
    return item.title.toLowerCase().includes(query);
  });
  const selectComputer = (id: string) => {
    ownerSpaces?.onSelectSpace(null);
    onSelect(id);
  };
  return (
    <div className="st-sidebar" ref={container}>
      <SidebarSearch value={search} onChange={onSearch} />
      {showWorkspacePanes ? <div className="st-sidebar-top" style={{ maxHeight: `${Math.round((preview ?? split) * 100)}%` }}>
        <SectionHeader label="Computers" count={computers.length} actions={onAddComputer ? <IconButton icon={Plus} label="Add a computer" onClick={onAddComputer} /> : null} />
        <ComputersList computers={computers} selection={selection} onSelect={selectComputer} computerActions={computerActions} computerInlineCreate={computerInlineCreate} />
        {ownerSpaces ? <SidebarScopePane {...ownerSpaces} /> : null}
        {signedIn ? null : (
          <EmptyState align="start" icon={Server} title="Add a Matrix computer" description="Sign in to run agents on a cloud computer that stays on when your Mac sleeps." actions={<Button tone="studio" variant="outline" size="sm" onClick={onSignIn}>Sign in</Button>} />
        )}
      </div> : <NoComputers onAddComputer={onAddComputer} onUseThisMac={onUseThisMac} />}
      {projects}
      {showWorkspacePanes ? <>
        <PaneDivider container={container} split={split} onPreview={setPreview} onCommit={onSplitChange} />
        <div className="st-sidebar-bottom">
          <SectionHeader
            label={selectedSpace?.label ?? (selection === "all" ? "All computers" : (selected?.label ?? "Computer"))}
            note={!selectedSpace && selection === "all" ? "grouped by computer" : undefined}
            actions={<>
              <IconButton icon={ListFilter} label="Filter" />
              {onNew ? <IconButton icon={Plus} label="New…" onClick={onNew} /> : null}
            </>}
          />
          {notice}
          {selectedSpace?.membersStatus === "pending" ? <p role="status">Loading space items</p> : null}
          {selectedSpace?.membersStatus === "unavailable" ? <p role="status">Space items unavailable</p> : null}
          <SidebarTree rows={scopedRows ?? rows} {...tree} />
          <StudioArchiveEntry count={archived} selected={archiveSelected} />
        </div>
      </> : null}
    </div>
  );
}
