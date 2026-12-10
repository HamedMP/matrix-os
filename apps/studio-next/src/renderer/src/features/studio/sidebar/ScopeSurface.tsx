import { Bookmark, Layers } from "lucide-react";
import { useMemo, useState, type MouseEvent } from "react";
import { useClient } from "@/platform/client";
import type { SurfaceProps, Tab } from "@/platform/feature";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { cx, EmptyState, Icon, LetterTile } from "@matrix-os/studio-ui";
import { useSidebarGroups } from "../collapse";
import { openItem, openSplit, renameItem, setTabPinned, targetOf } from "./actions";
import type { ItemRef } from "./assemble";
import { useSidebarConfig } from "./config";
import { useSidebarData } from "./data";
import { ItemMenu, openChatMenu, type At } from "./menus";
import { inScope, listRows, type SbItem, type Scope, type ScopeKind, type SidebarData } from "./model";
import { computerGlyph, EmptyRow, IdleRow, ItemRow, MoreRow, SpaceSquare, SplitRow } from "./rows";
import { ProjectPage } from "./ProjectPage";
import { SPACE_COLORS, spaceColorFor, useLocalSpaces, type SpaceColor } from "./spaces";
import { useSidebarUi } from "./ui-state";

/**
 * A scope in its own tab (Figma 95.11/95.12): a space, computer or folder shows only its agents,
 * terminals and chats (chips All, Agents, Terminals, Chats) beside the one you open; a project
 * opens its project page (14.1). Independent of the sidebar's selection; pinnable.
 */

const KINDS: readonly ScopeKind[] = ["space", "computer", "project", "folder"];
type Filter = "all" | "agent" | "terminal" | "chat";

export function scopeOfTab(tab: Tab): Scope | null {
  const kind = tab.params.scope;
  const id = tab.params.scopeId;
  if (typeof kind !== "string" || typeof id !== "string" || !(KINDS as readonly string[]).includes(kind)) return null;
  return { kind: kind as ScopeKind, id };
}

/** The tab's lead (95.12): a space's colour square, a computer's glyph, a project's or folder's letter tile. */
export function ScopeTabLead({ tab }: { tab: Tab }) {
  const scope = scopeOfTab(tab);
  const doc = useLocalSpaces((state) => state.doc);
  if (scope?.kind === "space") {
    const saved = (SPACE_COLORS as readonly unknown[]).includes(tab.params.color) ? (tab.params.color as SpaceColor) : undefined;
    const color = doc.colors[scope.id] ?? doc.spaces.find((space) => space.id === scope.id)?.color ?? saved ?? spaceColorFor(scope.id);
    return <SpaceSquare color={color} />;
  }
  if (scope?.kind === "computer") return <Icon icon={computerGlyph(scope.id === "this-mac" ? "this-mac" : scope.id === "primary" ? "cloud" : "ssh")} size={14} className="shrink-0 text-text-muted" />;
  return <LetterTile letter={tab.title.charAt(0).toLowerCase()} />;
}

/** A tree list of some rows (scoped tab, project page lists), with the sidebar's rows and menus. */
export function ScopeList({ data, items, scopeKey, name, onOpen }: { data: SidebarData; items: readonly SbItem[]; scopeKey: string; name: string; onOpen?(item: SbItem): void }) {
  const client = useClient();
  const config = useSidebarConfig((state) => state.config);
  const groups = useSidebarGroups((state) => state.groups);
  const renaming = useSidebarUi((state) => state.renaming);
  const [menu, setMenu] = useState<{ item: SbItem; at: At } | null>(null);
  const rows = useMemo(() => listRows(config, data, items, { query: "", chips: [], selection: null, isOpen: (key, fallback) => groups[`${scopeKey}/${key}`] ?? fallback }, {
    scope: "list", name, offset: 0, tag: null, searching: false,
  }), [config, data, items, groups, scopeKey, name]);
  const toggle = (key: string, fallback = true) => useSidebarGroups.getState().toggle(`${scopeKey}/${key}`, fallback);
  const ctx = () => shellContext(client);
  const open = onOpen ?? ((item: SbItem) => openItem(ctx(), item));
  return (
    <div role="tree" aria-label={name} className="ph-no-capture flex flex-col gap-px">
      {rows.map((row) => {
        if (row.type === "item" || row.type === "pane") {
          return (
            <ItemRow
              key={row.key}
              row={row}
              renaming={renaming === row.item.key}
              onOpen={() => open(row.item)}
              {...(row.type === "item" && row.expandable ? { onToggle: () => toggle(row.key) } : {})}
              onMenu={(event: MouseEvent) => {
                if (event.type === "contextmenu" && openChatMenu(row.item, { x: event.clientX, y: event.clientY })) return;
                setMenu({ item: row.item, at: { x: event.clientX, y: event.clientY } });
              }}
              onRename={() => { if (targetOf(row.item)) useSidebarUi.getState().setRenaming(row.item.key); }}
              onRenameDone={(value) => { useSidebarUi.getState().setRenaming(null); if (value) void renameItem(ctx(), row.item, value); }}
            />
          );
        }
        if (row.type === "split") return <SplitRow key={row.key} row={row} onOpen={() => openSplit(row.split)} onToggle={() => toggle(row.key)} />;
        if (row.type === "more") return <MoreRow key={row.key} row={row} onToggle={() => toggle(row.key, false)} />;
        if (row.type === "idle") return <IdleRow key={row.key} row={row} selecting={false} onToggle={() => toggle(row.key, false)} onSelectMode={() => toggle(row.key, false)} />;
        if (row.type === "empty") return <EmptyRow key={row.key} label={row.label} />;
        return null;
      })}
      {menu ? <ItemMenu item={menu.item} data={data} at={menu.at} onClose={() => setMenu(null)} /> : null}
    </div>
  );
}

export function ScopeSurface({ tab, active }: SurfaceProps) {
  const scope = scopeOfTab(tab);
  const { data } = useSidebarData();
  if (!scope) return <div className="flex flex-1 items-center justify-center"><EmptyState icon={Layers} title="Nothing to show" description="This tab lost its scope. Close it and open the space again." /></div>;
  if (scope.kind === "project") {
    const project = data.projects.find((candidate) => candidate.id === scope.id);
    if (!project) return <div className="flex flex-1 items-center justify-center"><EmptyState icon={Layers} title="Project not found" description="It may still be loading, or it moved off this computer." /></div>;
    return <ProjectPage project={project} data={data} tabId={tab.id} />;
  }
  return <ScopedView tab={tab} scope={scope} data={data} active={active} />;
}

function ScopedView({ tab, scope, data, active }: { tab: Tab; scope: Scope; data: SidebarData; active: boolean }) {
  const client = useClient();
  const [filter, setFilter] = useState<Filter>("all");
  const [embed, setEmbed] = useState<Tab | null>(null);
  const items = useMemo(() => data.items.filter((item) => inScope(item, scope)), [data.items, scope]);
  const shown = filter === "all" ? items : items.filter((item) => item.kind === filter);
  const space = scope.kind === "space" ? data.spaces.find((candidate) => candidate.id === scope.id) : undefined;
  const computer = data.computers.find((candidate) => candidate.slot === (space?.computer ?? (scope.kind === "computer" ? scope.id : scope.id.split(":")[0])));
  const title = space?.name ?? (scope.kind === "computer" ? computer?.label ?? scope.id : scope.id.slice(scope.id.indexOf(":") + 1));
  const subtitle = scope.kind === "space"
    ? `Space on ${computer?.label ?? "this computer"}${space?.repo ? ` · ${space.repo}` : ""}${space?.behind ? ` ↓${space.behind}` : ""}${space?.local ? " · kept on this device" : ""}`
    : scope.kind === "computer" ? "Everything running on this computer" : `Folder on ${computer?.label ?? "this computer"}`;
  const pinned = tab.params.pinned === true;
  const counts = { agent: items.filter((item) => item.kind === "agent").length, terminal: items.filter((item) => item.kind === "terminal").length, chat: items.filter((item) => item.kind === "chat").length };

  /** Opens the row beside the list: terminals and chats render here; anything else opens normally. */
  const show = (item: SbItem) => {
    const target = targetOf(item);
    if (target) {
      setEmbed({ id: `${tab.id}:e:${target.tabId}`.slice(0, 128), kind: "terminal", title: item.title, computer: target.computer, params: { workspaceId: target.workspaceId, tabId: target.tabId } });
      return;
    }
    const ref = item.ref as ItemRef | undefined;
    if (ref?.type === "chat") {
      const base = shellContext(client);
      ref.row.open({ ...base, openTab: (input) => {
        const id = `${tab.id}:e:${(input.id ?? input.title).replace(/[^A-Za-z0-9._:-]/g, "_")}`.slice(0, 128);
        setEmbed({ ...input, id });
        return id;
      } });
      return;
    }
    openItem(shellContext(client), item);
  };
  const surface = embed ? registry.surfaces.get(embed.kind) : undefined;
  const Embedded = surface?.component;
  const selectedKey = embed ? items.find((item) => targetOf(item)?.tabId === embed.params.tabId || (item.ref as ItemRef | undefined)?.type === "chat" && embed.id.endsWith(item.key.replace(/^chat:/, "")))?.key : undefined;
  const listItems = useMemo(() => shown.map((item) => ({ ...item, selected: item.key === selectedKey })), [shown, selectedKey]);

  return (
    <div className="flex min-h-0 flex-1 bg-surface-sunken">
      <div className="flex w-[300px] shrink-0 flex-col gap-px overflow-y-auto rounded-br-lg bg-surface-chrome px-2 pt-3 pb-3">
        <div className="flex h-6 shrink-0 items-center gap-2 px-2">
          {space ? <SpaceSquare color={space.color} /> : scope.kind === "computer" && computer ? <Icon icon={computerGlyph(computer.kind)} size={14} className="text-text-primary" /> : <LetterTile letter={title.charAt(0)} />}
          <span className="type-body-medium min-w-0 truncate text-text-primary">{title}</span>
          <button
            type="button"
            aria-pressed={pinned}
            aria-label={pinned ? "Unpin this tab" : "Pin this tab"}
            title={pinned ? "Unpin" : "Pin to the left of the tab bar"}
            onClick={() => setTabPinned(tab.id, !pinned)}
            className="flex size-5 items-center justify-center rounded-[4px] text-text-muted hover:bg-sidebar-hover"
          >
            <Icon icon={Bookmark} size={12} className={pinned ? "fill-current" : ""} />
          </button>
        </div>
        {/* shrink-0: in a long list the truncated subtitle would otherwise collapse under the chips. */}
        <p className="type-caption shrink-0 truncate px-2 pb-2 text-text-faint">{subtitle}</p>
        {/* 95.12: the four chips sit on one line in the 300px list. */}
        <div role="group" aria-label="Show" className="flex shrink-0 flex-wrap gap-1 px-1 pb-2">
          {([["all", "All", items.length], ["agent", "Agents", counts.agent], ["terminal", "Terminals", counts.terminal], ["chat", "Chats", counts.chat]] as const).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
              className={cx("type-small flex h-6 items-center gap-1 rounded-full border px-2 whitespace-nowrap", filter === id ? "border-transparent bg-tint-info text-tint-text-info" : "border-border-default bg-surface-base text-text-primary hover:bg-sidebar-hover")}
            >
              {label} <span className={filter === id ? "" : "text-text-faint"}>{count}</span>
            </button>
          ))}
        </div>
        <ScopeList data={data} items={listItems} scopeKey={tab.id} name={title} onOpen={show} />
        {!shown.length ? <EmptyRow label="Nothing here yet." /> : null}
        <p className="type-caption px-2 pt-3 text-text-faint">Only what is in {title}. Everything else stays in the sidebar.</p>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {Embedded && embed ? <Embedded tab={embed} active={active} /> : (
          <div className="flex flex-1 items-center justify-center">
            <EmptyState icon={Layers} title={`Open something in ${title}`} description="Pick a terminal, agent or chat on the left. It opens here, inside this tab." />
          </div>
        )}
      </div>
    </div>
  );
}
