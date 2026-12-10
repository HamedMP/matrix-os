import { useCallback, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { askConfirm } from "@/shell/confirm";
import { Button, cx, useVirtualRows, type AgentStatus } from "@matrix-os/studio-ui";
import { useSidebarGroups } from "../collapse";
import { useProjectsStore } from "../projects";
import { NewTabPicker } from "@/shell/NewTabPicker";
import { closeItem, openItem, openScope, openSplit, renameItem, canRename } from "./actions";
import { useSidebarConfig } from "./config";
import { useSidebarData } from "./data";
import { GroupByMenu, ItemMenu, openChatMenu, ScopeMenu, type At } from "./menus";
import { buildSidebarModel, rowHeight, type SbItem, type SbSpace, type Scope, type SidebarData, type SidebarRow, type StatusChip } from "./model";
import {
  ComputerRow, Divider, EmptyRow, GroupRow, Head, IdleRow, ItemRow, MoreRow, NewSpaceRow, ProjectRow, SidebarSearch, SpaceRow, SplitRow, StatusSubRow, SubRow,
} from "./rows";
import { LensBar, PinnedZone } from "./zones";
import { renameSpace, spaceColorFor, useLocalSpaces } from "./spaces";
import { useSidebarUi } from "./ui-state";

/**
 * Studio sidebar, option A (Figma 95.16 `3593:438`, Hamed 13:4x): search, then "Spaces & projects"
 * (computers › spaces › projects from repos), then the selected space's agents, terminals and
 * chats. Built from the declarative SidebarConfig; one virtualized list, fast at 150+ terminals.
 */

type Display = SidebarRow | { type: "new-space"; key: string; computer: string };
type MenuState =
  | { kind: "item"; item: SbItem; at: At }
  | { kind: "space"; space: SbSpace; at: At }
  | { kind: "computer"; slot: string; at: At }
  | { kind: "project"; id: string; at: At }
  | { kind: "folder"; id: string; label: string; computer: string; at: At }
  | { kind: "groupby"; at: At }
  | null;

const CHIPS: { id: StatusChip; label: string; status: AgentStatus }[] = [
  { id: "needs-you", label: "Needs you", status: "needs-you" },
  { id: "working", label: "Working", status: "working" },
  { id: "failed", label: "Failed", status: "failed" },
  { id: "done", label: "Done", status: "done" },
];

const at = (event: MouseEvent): At => (event.type === "contextmenu" ? { x: event.clientX, y: event.clientY } : { anchor: event.currentTarget as HTMLElement });

/** A new space's input row goes under that computer's last space. */
function withNewSpace(rows: readonly SidebarRow[], computer: string): Display[] {
  const out: Display[] = [...rows];
  let index = out.findIndex((row) => row.type === "computer" && row.computer.slot === computer);
  if (index < 0) return out;
  while (out[index + 1]?.type === "space") index += 1;
  out.splice(index + 1, 0, { type: "new-space", key: `new-space:${computer}`, computer });
  return out;
}

export function OptionASidebar() {
  const client = useClient();
  const config = useSidebarConfig((state) => state.config);
  const { data, status } = useSidebarData();
  const groups = useSidebarGroups((state) => state.groups);
  const selection = useSidebarUi((state) => state.selection);
  const query = useSidebarUi((state) => state.query);
  const chips = useSidebarUi((state) => state.chips);
  const renaming = useSidebarUi((state) => state.renaming);
  const creatingSpace = useSidebarUi((state) => state.creatingSpace);
  const idleSelect = useSidebarUi((state) => state.idleSelect);
  const projectsStore = useProjectsStore((state) => state.byComputer);
  const [menu, setMenu] = useState<MenuState>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const [picker, setPicker] = useState<string | null>(null);
  const pickerAnchor = useRef<HTMLElement | null>(null);

  const rows = useMemo(
    () => buildSidebarModel(config, data, { query, chips, selection, isOpen: (key, fallback) => groups[key] ?? fallback }),
    [config, data, query, chips, selection, groups],
  );
  const display: Display[] = useMemo(() => (creatingSpace ? withNewSpace(rows, creatingSpace) : rows), [rows, creatingSpace]);
  const scroller = useRef<HTMLDivElement>(null);
  const height = useCallback((index: number) => {
    const row = display[index]!;
    return row.type === "new-space" ? 29 : rowHeight(row);
  }, [display]);
  const range = useVirtualRows({ scrollRef: scroller, count: display.length, rowHeight: height });

  const ctx = () => shellContext(client);
  const toggle = (key: string, fallback = true) => useSidebarGroups.getState().toggle(key, fallback);
  const projectRef = (sbProjectId: string): { id: string; cwd: string } | null => {
    const at = sbProjectId.indexOf(":");
    const project = (projectsStore[sbProjectId.slice(0, at)] ?? []).find((candidate) => candidate.id === sbProjectId.slice(at + 1));
    return project ? { id: project.id, cwd: project.cwd } : null;
  };
  const spaceProject = (space: SbSpace) => {
    const project = space.repo ? (projectsStore[space.computer] ?? []).find((candidate) => candidate.name === space.repo) : undefined;
    return project ? { id: project.id, cwd: project.cwd } : null;
  };
  const toggleComputer = (slot: string, all: boolean) => {
    const offline = (computer: string) => data.computers.find((entry) => entry.slot === computer)?.health === "offline";
    const current = groups[`computer:${slot}`] ?? !offline(slot);
    if (!all) { toggle(`computer:${slot}`, !offline(slot)); return; }
    // ⌥-click (95.13): every computer follows this one.
    for (const computer of data.computers) {
      const open = groups[`computer:${computer.slot}`] ?? !offline(computer.slot);
      if (open === current) toggle(`computer:${computer.slot}`, !offline(computer.slot));
    }
  };
  const commitRename = (item: SbItem, value: string | null) => {
    useSidebarUi.getState().setRenaming(null);
    if (value) void renameItem(ctx(), item, value);
  };
  const searching = query.trim().length > 0 || chips.length > 0;
  const firstHit = () => display.find((row): row is Extract<SidebarRow, { type: "item" }> => row.type === "item")?.item;

  const bulkClose = async () => {
    const keys = idleSelect ?? [];
    if (!keys.length) { useSidebarUi.getState().setIdleSelect(null); return; }
    const ok = await askConfirm({ title: `Close ${keys.length} idle terminal${keys.length === 1 ? "" : "s"}?`, body: "Pinned and running terminals are skipped. Their folders stay.", confirm: "Close" });
    if (!ok) return;
    const items = data.items.filter((entry) => keys.includes(entry.key) && entry.status === "idle" && !entry.pinned);
    for (const entry of items) await closeItem(ctx(), entry);
    useSidebarUi.getState().setIdleSelect(null);
    ctx().notify({ id: "sidebar-bulk-close", tone: "success", title: `Closed ${items.length} terminal${items.length === 1 ? "" : "s"}`, ...(items.length < keys.length ? { body: `${keys.length - items.length} skipped (pinned or running).` } : {}) });
  };

  const renderRow = (row: Display) => {
    switch (row.type) {
      case "new-space":
        return (
          <NewSpaceRow
            onCancel={() => useSidebarUi.getState().setCreatingSpace(null)}
            onCommit={(name) => {
              const id = useLocalSpaces.getState().create({ computer: row.computer, name, color: spaceColorFor(`${row.computer}:${name}`) });
              useSidebarUi.getState().setCreatingSpace(null);
              if (id) useSidebarUi.getState().select({ kind: "space", id });
            }}
          />
        );
      case "head":
        return (
          <Head
            row={row}
            onAdd={() => useSidebarUi.getState().setCreatingSpace(selectedComputer(data, selection) ?? data.computers.find((computer) => computer.health !== "offline")?.slot ?? null)}
            {...(config.layout === "scopes" && (row.key === "head:scopes" || (config.groupBy !== "space" && row.key === "head:list")) ? { onGroupBy: (event: MouseEvent) => setMenu({ kind: "groupby", at: at(event) }) } : {})}
            onHistory={() => toggle("idle:list", false)}
            {...(row.label === "Results" ? { onClear: () => useSidebarUi.getState().clearSearch() } : {})}
          />
        );
      case "computer":
        return (
          <ComputerRow
            row={row}
            onToggle={(all) => toggleComputer(row.computer.slot, all)}
            onAdd={(event) => { pickerAnchor.current = event.currentTarget as HTMLElement; setPicker(row.computer.slot); }}
            onMenu={(event) => setMenu({ kind: "computer", slot: row.computer.slot, at: at(event) })}
            onOpenTab={() => openScope(ctx(), { kind: "computer", id: row.computer.slot }, row.computer.label, row.computer.slot)}
          />
        );
      case "space":
        return (
          <SpaceRow
            row={row}
            renaming={renaming === `space:${row.space.id}`}
            onSelect={() => useSidebarUi.getState().select({ kind: "space", id: row.space.id })}
            onOpenTab={() => openScope(ctx(), { kind: "space", id: row.space.id }, row.space.name, row.space.computer, false, row.space.color)}
            onMenu={(event) => setMenu({ kind: "space", space: row.space, at: at(event) })}
            onRename={() => useSidebarUi.getState().setRenaming(`space:${row.space.id}`)}
            onRenameDone={(value) => {
              useSidebarUi.getState().setRenaming(null);
              if (value) useLocalSpaces.getState().apply((doc) => renameSpace(doc, row.space.id, value));
            }}
          />
        );
      case "sub":
        return <SubRow label={row.label} />;
      case "project":
        return (
          <ProjectRow
            row={row}
            onSelect={() => useSidebarUi.getState().select({ kind: "project", id: row.project.id })}
            onOpenTab={() => openScope(ctx(), { kind: "project", id: row.project.id }, row.project.name, row.project.computer)}
            onMenu={(event) => setMenu({ kind: "project", id: row.project.id, at: at(event) })}
          />
        );
      case "divider":
        return <Divider />;
      case "group":
        return (
          <GroupRow
            row={row}
            onToggle={() => toggle(row.key)}
            {...(row.scope ? {
              onOpenTab: () => openScope(ctx(), row.scope!, row.label, scopeComputer(data, row.scope!), false, row.color),
              onMenu: (event: MouseEvent) => {
                const scope = row.scope!;
                const where = at(event);
                if (scope.kind === "space") { const space = data.spaces.find((entry) => entry.id === scope.id); if (space) setMenu({ kind: "space", space, at: where }); }
                else if (scope.kind === "computer") setMenu({ kind: "computer", slot: scope.id, at: where });
                else if (scope.kind === "project") setMenu({ kind: "project", id: scope.id, at: where });
                else setMenu({ kind: "folder", id: scope.id, label: row.label, computer: scopeComputer(data, scope) ?? "", at: where });
              },
            } : {})}
          />
        );
      case "item":
      case "pane": {
        const item = row.item;
        const idleKeys = idleSelect !== null ? display.find((candidate): candidate is Extract<SidebarRow, { type: "idle" }> => candidate.type === "idle")?.keys : undefined;
        const selectable = idleSelect !== null && idleKeys?.includes(item.key);
        return (
          <ItemRow
            row={row}
            renaming={renaming === item.key}
            showProcess={config.rows.process}
            onOpen={() => openItem(ctx(), item)}
            {...(row.type === "item" && row.expandable ? { onToggle: () => toggle(row.key) } : {})}
            onMenu={(event) => {
              if (event.type === "contextmenu" && openChatMenu(item, { x: event.clientX, y: event.clientY })) return;
              setMenu({ kind: "item", item, at: at(event) });
            }}
            onRename={() => { if (canRename(item)) useSidebarUi.getState().setRenaming(item.key); }}
            onRenameDone={(value) => commitRename(item, value)}
            select={selectable ? {
              checked: idleSelect!.includes(item.key),
              toggle: () => useSidebarUi.getState().setIdleSelect(idleSelect!.includes(item.key) ? idleSelect!.filter((key) => key !== item.key) : [...idleSelect!, item.key]),
            } : null}
          />
        );
      }
      case "split":
        return <SplitRow row={row} onOpen={() => openSplit(row.split)} onToggle={() => toggle(row.key)} />;
      case "more":
        return <MoreRow row={row} onToggle={() => toggle(row.key, false)} />;
      case "idle":
        return <IdleRow row={row} selecting={idleSelect !== null} onToggle={() => toggle(row.key, false)} onSelectMode={() => useSidebarUi.getState().setIdleSelect([...row.keys])} />;
      case "empty":
        return <EmptyRow label={row.label} />;
      case "status":
        return <StatusSubRow row={row} />;
    }
  };

  const items: ReactNode[] = [];
  for (let index = range.start; index < range.end; index += 1) {
    const row = display[index]!;
    items.push(<div key={row.key} style={{ height: height(index) }} className="pb-px">{renderRow(row)}</div>);
  }

  return (
    <div className="ph-no-capture flex h-full flex-col gap-px overflow-hidden px-2 pt-2 pb-2">
      <SidebarSearch
        value={query}
        onChange={(value) => useSidebarUi.getState().setQuery(value)}
        onEscape={() => useSidebarUi.getState().clearSearch()}
        onEnter={() => { const hit = firstHit(); if (hit) openItem(ctx(), hit); }}
        onFocusChange={setSearchFocused}
      />
      {searchFocused || searching ? (
        <div role="group" aria-label="Status" className="flex h-7 shrink-0 items-center gap-1 px-0.5">
          {CHIPS.map((chip) => (
            <button
              key={chip.id}
              type="button"
              aria-pressed={chips.includes(chip.id)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => useSidebarUi.getState().toggleChip(chip.id)}
              className={cx("type-caption flex h-[22px] items-center gap-1 rounded-full border px-2", chips.includes(chip.id) ? "border-border-strong bg-sidebar-selected text-text-primary" : "border-border-default text-text-muted hover:bg-sidebar-hover")}
            >
              {chip.label}
            </button>
          ))}
        </div>
      ) : null}
      {config.layout === "lenses" ? <LensBar onMenu={(event) => setMenu({ kind: "groupby", at: at(event) })} /> : null}
      {config.layout === "lenses" && !searching ? <PinnedZone /> : null}
      {status === "loading" && data.computers.length === 0 ? <EmptyRow label="Loading computers…" /> : null}
      {status === "error" && data.computers.length === 0 ? <EmptyRow label="Couldn't load computers" /> : null}
      <div ref={scroller} role="tree" aria-label="Spaces, projects and sessions" className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]">
        {range.padTop ? <div aria-hidden style={{ height: range.padTop }} /> : null}
        {items}
        {range.padBottom ? <div aria-hidden style={{ height: range.padBottom }} /> : null}
      </div>
      {idleSelect !== null ? (
        <div className="flex h-9 shrink-0 items-center gap-2 rounded-md border border-border-default bg-surface-base px-2 shadow-[var(--shadow-card)]">
          <span className="type-small min-w-0 flex-1 text-text-primary">{idleSelect.length} selected</span>
          <Button size="sm" variant="ghost" onClick={() => useSidebarUi.getState().setIdleSelect(null)}>Cancel</Button>
          <Button size="sm" variant="destructive" disabled={!idleSelect.length} onClick={() => void bulkClose()}>Close {idleSelect.length}</Button>
        </div>
      ) : null}
      {menu?.kind === "item" ? <ItemMenu item={menu.item} data={data} at={menu.at} onClose={() => setMenu(null)} /> : null}
      {menu?.kind === "space" ? (
        <ScopeMenu target={{ kind: "space", space: menu.space, computer: data.computers.find((computer) => computer.slot === menu.space.computer), project: spaceProject(menu.space) }} at={menu.at} onClose={() => setMenu(null)} />
      ) : null}
      {menu?.kind === "computer" && data.computers.some((computer) => computer.slot === menu.slot) ? (
        <ScopeMenu target={{ kind: "computer", computer: data.computers.find((computer) => computer.slot === menu.slot)! }} at={menu.at} onClose={() => setMenu(null)} />
      ) : null}
      {menu?.kind === "project" && data.projects.some((project) => project.id === menu.id) ? (() => {
        const project = data.projects.find((candidate) => candidate.id === menu.id)!;
        return <ScopeMenu target={{ kind: "project", project, computer: data.computers.find((computer) => computer.slot === project.computer), ref: projectRef(project.id) }} at={menu.at} onClose={() => setMenu(null)} />;
      })() : null}
      {menu?.kind === "folder" && menu.computer ? <ScopeMenu target={{ kind: "folder", id: menu.id, label: menu.label, computer: menu.computer }} at={menu.at} onClose={() => setMenu(null)} /> : null}
      {menu?.kind === "groupby" ? <GroupByMenu at={menu.at} onClose={() => setMenu(null)} /> : null}
      {picker ? <NewTabPicker anchor={pickerAnchor} open onClose={() => setPicker(null)} computer={picker} /> : null}
    </div>
  );
}

/** The computer a scope lives on (a scoped tab names it). */
function scopeComputer(data: SidebarData, scope: Scope): string | null {
  if (scope.kind === "computer") return scope.id;
  if (scope.kind === "space") return data.spaces.find((space) => space.id === scope.id)?.computer ?? null;
  if (scope.kind === "project") return data.projects.find((project) => project.id === scope.id)?.computer ?? null;
  return scope.id.slice(0, scope.id.indexOf(":")) || null;
}

/** The computer of the selected space or project, for "+ New space". */
function selectedComputer(data: SidebarData, selection: ReturnType<typeof useSidebarUi.getState>["selection"]): string | null {
  if (!selection) return null;
  if (selection.kind === "space") return data.spaces.find((space) => space.id === selection.id)?.computer ?? null;
  if (selection.kind === "project") return data.projects.find((project) => project.id === selection.id)?.computer ?? null;
  return null;
}
