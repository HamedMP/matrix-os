import { ChevronDown, ChevronRight, Cloud, FolderPlus, HardDrive, Laptop, Layers, ListFilter, Plus, Search, Server } from "lucide-react";
import { useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { useClient } from "@/platform/client";
import type { ComputerKind, StudioComputer } from "@/platform/computers";
import type { SessionRow } from "@/platform/feature";
import { shellContext } from "@/platform/shell-context";
import { useStudioComputers } from "./computers";
import { useWorkspace } from "@/platform/workspace";
import { useComputerFilter } from "@/shell/computer-filter";
import { useRunCommand } from "@/shell/commands";
import { canReorder, reorderRow, rowTarget } from "@/features/terminals/row-actions";
import { TerminalRowMenu } from "@/features/terminals/RowMenu";
import { localBridge } from "@/features/terminals/local";
import { cx, Dot, GlyphIcon, Icon, IconButton, Kbd, LetterTile, Menu, MenuItem, MenuSeparator, Spinner, StatusGlyph } from "@matrix-os/studio-ui";
import { openChatRowMenu } from "@/features/chat/menu";
import { formatKeys, IS_MAC } from "@/platform/keys";
import { FILTER_CAPTION, filterRows, SESSION_FILTERS, useSessionFilter, visibleRows } from "./filter";
import { fixtureActive } from "@/platform/launch";
import { openAddProject } from "./AddProject";
import { useGroupOpen } from "./collapse";
import { FIXTURE_STATUS } from "./fixtures";
import { computerIcon, launch, type LaunchKind } from "./LaunchPicker";
import { NewTabPicker } from "@/shell/NewTabPicker";
import { useFollowProjects, useProjectsStore } from "./projects";
import { buildSessionTree, countStatuses, KIND_LABEL, markOffline, rowCount, type ComputerGroup, type KindGroup, type ProjectGroup, type SessionKind } from "./tree";
import { useKindedRows } from "./use-sessions";
import { ComputerMenu, ProjectMenu } from "./menus";

/**
 * Studio/Sidebar "all computers" (3088:39760, 3b.13): search, the Computers pane, then every session
 * grouped computer › project › kind (Terminals, Chats, Agents). Every group collapses with its chevron
 * and remembers it; each computer's and project's "+" opens the New… launch picker (3b.16).
 */
export function StudioSidebar() {
  const { computers, status } = useStudioComputers();
  const kinded = markOffline(useKindedRows(), computers);
  const rows = kinded.map((entry) => entry.row);
  const only = useComputerFilter((state) => state.slot);
  const setOnly = useComputerFilter((state) => state.set);
  const byComputer = useProjectsStore((state) => state.byComputer);
  useFollowProjects(computers.filter((computer) => computer.health !== "offline" && computer.kind !== "this-mac").map((computer) => computer.slot));
  const filter = useSessionFilter((state) => state.filter);
  const setFilter = useSessionFilter((state) => state.set);
  const tree = buildSessionTree(computers, filterRows(kinded, filter), only, byComputer);
  const running = FIXTURE_STATUS.running;
  const run = useRunCommand();
  const onlyComputer = computers.find((computer) => computer.slot === only);
  const newOn = onlyComputer?.health !== "offline" && onlyComputer ? onlyComputer
    : computers.find((computer) => computer.health === "online" && computer.kind !== "this-mac") ?? computers.find((computer) => computer.health !== "offline");

  return (
    <div className="flex h-full flex-col gap-px overflow-hidden px-2 pt-0.5 pb-2">
      <SearchField onOpen={() => run("palette.open")} />

      <div className="flex flex-col gap-px">
        <SectionHeader
          label="Computers"
          count={String(computers.length)}
          filter={(
            <FilterButton label="Filter computers" title="Show">
              {(close) => (
                <>
                  <MenuItem checked={only === null} onSelect={() => { close(); setOnly(null); }}>All computers</MenuItem>
                  <MenuSeparator />
                  {computers.map((computer) => (
                    <MenuItem key={computer.slot} checked={only === computer.slot} disabled={computer.health === "offline"} onSelect={() => { close(); setOnly(computer.slot); }}>{computer.label}</MenuItem>
                  ))}
                </>
              )}
            </FilterButton>
          )}
          onAdd={() => run("computers.add")}
          addLabel="Bring a computer"
        />
        <Row selected={only === null} onClick={() => setOnly(null)} lead={<Icon icon={Layers} size={16} className="text-text-muted" />}
          label="All computers" strong meta={fixtureActive("figma") ? `${running} running` : sessionsMeta(rows.filter((row) => row.computer !== null))} />
        {status === "loading" && computers.length === 0 ? <div className="type-caption px-2 py-1.5 text-text-faint">Loading computers…</div> : null}
        {status === "error" && computers.length === 0 ? <div className="type-caption px-2 py-1.5 text-text-faint">Couldn't load computers</div> : null}
        {computers.map((computer) => (
          <Row
            key={computer.slot}
            selected={only === computer.slot}
            dim={computer.health === "offline"}
            onClick={() => setOnly(computer.slot)}
            lead={<Icon icon={leadIcon(computer.kind, computer.health)} size={16} className="text-text-muted" />}
            label={computer.label}
            badge={<HealthDot computer={computer} />}
            meta={computerMeta(computer, rows)}
          />
        ))}
      </div>

      <div className="flex h-[11px] shrink-0 items-center justify-center" aria-hidden>
        <div className="h-[3px] w-7 rounded-[2px] bg-border-strong" />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto">
        <div className="flex h-7 shrink-0 items-center gap-1.5 pr-1 pl-2">
          <span className="type-small-medium max-w-full shrink-0 truncate whitespace-nowrap text-text-primary">{onlyComputer ? onlyComputer.label : "All computers"}</span>
          <span className="type-caption min-w-0 truncate whitespace-nowrap text-text-faint">{filter !== "all" ? FILTER_CAPTION[filter] : onlyComputer ? "" : FILTER_CAPTION.all}</span>
          <div className="min-w-px flex-1" />
          <FilterButton label="Filter sessions" title="Show" active={filter !== "all"}>
            {(close) => SESSION_FILTERS.map((option) => (
              <MenuItem key={option.id} checked={filter === option.id} onSelect={() => { close(); setFilter(option.id); }}>{option.label}</MenuItem>
            ))}
          </FilterButton>
          {/* Figma 3088:39760: the sessions header's "+" is the same New… menu, on the shown (or first online) computer. */}
          {newOn ? <NewButton label={`New on ${newOn.label}`} computer={newOn.slot} /> : null}
        </div>
        {tree.computers.map((group) => <ComputerSection key={group.computer.slot} group={group} rows={rows} />)}
        {filter !== "all" && tree.computers.every((group) => group.loose.length === 0 && group.projects.every((project) => rowCount(project.kinds) === 0)) ? (
          <button type="button" onClick={() => setFilter("all")} className="type-caption flex h-7 shrink-0 items-center rounded-md px-2 text-left text-text-faint hover:bg-sidebar-hover">
            Nothing {FILTER_CAPTION[filter]} · Show all
          </button>
        ) : null}
      </div>

      {tree.chats.length > 0 ? <ChatsSection chats={tree.chats} /> : null}
    </div>
  );
}

/**
 * "3 running" counts what is busy right now (working or waiting for the person), the same
 * sessions Agents › Running lists; idle shells and read chats only make "12 open".
 */
function sessionsMeta(rows: readonly SessionRow[]): string {
  const { working, needsYou } = countStatuses(rows);
  if (working + needsYou) return `${working + needsYou} running`;
  const open = rows.filter((row) => row.status !== "offline" && row.status !== "failed").length;
  return open ? `${open} open` : "";
}

/** Figma: "7 running" for a computer with work, else its kind ("local", "ssh") or health. */
function computerMeta(computer: StudioComputer, rows: readonly SessionRow[]): string {
  if (computer.meta) return computer.meta;
  return sessionsMeta(rows.filter((row) => row.computer === computer.slot)) || (computer.kind === "this-mac" ? "local" : computer.kind === "ssh" ? "ssh" : "");
}

function leadIcon(kind: ComputerKind, health: StudioComputer["health"]): LucideIcon {
  if (kind === "cloud") return Cloud;
  if (kind === "this-mac") return Laptop;
  if (kind === "offline-laptop" || health === "offline") return HardDrive;
  return Server;
}

function HealthDot({ computer }: { computer: StudioComputer }) {
  return <Dot tone={computer.health === "online" ? "done" : computer.health === "offline" ? "idle" : "working"} />;
}

function SearchField({ onOpen }: { onOpen(): void }) {
  return (
    <button type="button" onClick={onOpen} className="flex h-7 w-full shrink-0 items-center gap-1.5 rounded-md bg-sidebar-hover pr-1.5 pl-2 text-left">
      <Icon icon={Search} size={14} className="text-text-muted" />
      <span className="type-body min-w-0 flex-1 text-text-muted">Search</span>
      <Kbd>{formatKeys("mod+k", IS_MAC)}</Kbd>
    </button>
  );
}

function SectionHeader({ label, count, filter, onAdd, addLabel, open, onToggle }: {
  label: string; count: string; filter: ReactNode; onAdd(): void; addLabel: string; open?: boolean; onToggle?(): void;
}) {
  const title = (
    <>
      <span className="type-small-medium text-text-muted">{label}</span>
      <span className="type-caption text-text-faint">{count}</span>
    </>
  );
  return (
    <div className="flex h-7 shrink-0 items-center gap-1.5 pr-1 pl-2">
      {onToggle ? <button type="button" aria-expanded={open} onClick={onToggle} className="flex items-center gap-1.5 rounded-sm">{title}</button> : title}
      <div className="min-w-px flex-1" />
      {filter}
      <IconButton icon={Plus} label={addLabel} onClick={onAdd} />
    </div>
  );
}

/** The list-filter button of a sidebar header: opens its choices in a menu under it. */
function FilterButton({ label, title, active = false, children }: { label: string; title: string; active?: boolean; children(close: () => void): ReactNode }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <IconButton ref={anchor} icon={ListFilter} label={label} active={active} aria-expanded={open} onClick={() => setOpen((value) => !value)} />
      <Menu anchor={anchor} open={open} onClose={close} label={label} title={title} width={200} align="end">{children(close)}</Menu>
    </>
  );
}

function Row({ lead, label, badge, meta, selected, dim, strong, onClick }: {
  lead: ReactNode; label: string; badge?: ReactNode; meta?: string; selected?: boolean; dim?: boolean; strong?: boolean; onClick(): void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cx("flex h-7 w-full shrink-0 items-center gap-2 rounded-md px-2 py-[5px] text-left transition-colors duration-100", selected ? "bg-sidebar-selected" : "hover:bg-sidebar-hover", dim && "opacity-60")}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">{lead}</span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className={cx(strong ? "type-body-medium" : "type-body", "truncate text-text-primary")}>{label}</span>
        {badge}
      </span>
      {meta ? <span className="type-caption shrink-0 whitespace-nowrap text-text-faint">{meta}</span> : null}
    </button>
  );
}

/** Sessions a project's New… menu starts inside the project (its folder, its workspace). */
const PROJECT_SESSIONS: Record<string, LaunchKind> = { "terminals.new": "terminal", "terminals.agent": "agent", "chat.new-tab": "chat" };

/**
 * A "+" on a computer or project row: the same New… menu as the tab bar's "+" (Figma L7.1), already
 * on that computer. On a project row, New terminal / agent / chat start in the project.
 */
function NewButton({ label, computer, project, className }: { label: string; computer: string; project?: { id: string; cwd: string; name: string }; className?: string }) {
  const client = useClient();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton ref={anchor} icon={Plus} label={label} onClick={() => setOpen((value) => !value)} className={className} />
      <NewTabPicker
        anchor={anchor}
        open={open}
        onClose={() => setOpen(false)}
        computer={computer}
        {...(project ? {
          place: project.name,
          runAction: (action, slot) => {
            const kind = PROJECT_SESSIONS[action.id];
            if (!kind) return false;
            launch(client, { kind, computer: slot, project: { id: project.id, cwd: project.cwd }, split: false });
            return true;
          },
        } : {})}
      />
    </>
  );
}

function ComputerSection({ group, rows }: { group: ComputerGroup; rows: readonly SessionRow[] }) {
  const { computer } = group;
  const [open, toggle] = useGroupOpen(`computer:${computer.slot}`, computer.health !== "offline");
  const reconnecting = computer.health === "reconnecting";
  const offline = computer.health === "offline";
  const meta = computerMeta(computer, rows);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <div
        className={cx("group flex h-7 shrink-0 items-center gap-[7px] rounded-md pr-1 pl-1.5 hover:bg-sidebar-hover", offline && "opacity-60")}
        onContextMenu={(event) => { if (offline) return; event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); }}
      >
        {menu ? <ComputerMenu computer={computer.slot} label={computer.label} at={menu} onClose={() => setMenu(null)} /> : null}
        <button type="button" aria-expanded={open} onClick={toggle} className="flex max-w-[150px] min-w-0 shrink-0 items-center gap-[7px] rounded-sm text-left">
          <Icon icon={open ? ChevronDown : ChevronRight} size={12} className="shrink-0 text-text-muted" />
          <Icon icon={computerIcon(computer.kind)} size={14} className="shrink-0 text-text-primary" />
          <span className="type-body-medium truncate text-text-primary">{computer.label}</span>
        </button>
        {reconnecting ? <Spinner size={12} /> : offline ? <StatusGlyph status="offline" /> : <Dot tone="done" />}
        {meta ? <span className={cx("type-caption min-w-0 truncate whitespace-nowrap", reconnecting ? "text-tint-text-working" : "text-text-faint")}>{meta}</span> : null}
        <NewButton label={`New on ${computer.label}`} computer={computer.slot} className="ml-auto" />
      </div>
      {open ? (
        <>
          {/* Figma 3b.1: computer › its projects first (with their branch), then what runs outside a project. */}
          {group.projects.map((project) => <ProjectSection key={project.id} computer={computer.slot} project={project} />)}
          {!offline && computer.kind !== "this-mac" ? <AddProjectRow computer={computer.slot} /> : null}
          {group.loose.map((kinds) => <KindSection key={kinds.kind} parent={`computer:${computer.slot}`} group={kinds} computer={computer.slot} level={0} />)}
          {computer.kind === "this-mac" && group.projects.length === 0 && group.loose.length === 0 ? (
            <div className="type-caption flex h-7 items-center pl-[22px] text-text-faint">{localBridge() ? "No terminals yet" : "This Mac's terminals open in the desktop app."}</div>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function ProjectSection({ computer, project }: { computer: string; project: ProjectGroup }) {
  const [stored, toggle] = useGroupOpen(`project:${project.id}`);
  const count = rowCount(project.kinds);
  // A project with nothing running has nothing to open: no chevron, its "+" starts something.
  const empty = count === 0;
  const open = stored && !empty;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const known = project.project;
  return (
    <>
      <div
        className="group flex h-7 w-full shrink-0 items-center rounded-md pr-1 hover:bg-sidebar-hover"
        onContextMenu={(event) => { if (!known) return; event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); }}
      >
        {menu && known ? <ProjectMenu computer={computer} project={{ ...known, name: project.name }} at={menu} onClose={() => setMenu(null)} /> : null}
        <ToggleArea empty={empty} open={open} onToggle={toggle}>
          {empty ? <span className="size-3 shrink-0" aria-hidden /> : <Icon icon={open ? ChevronDown : ChevronRight} size={12} className="shrink-0 text-text-muted" />}
          <LetterTile letter={project.letter} />
          <span className="type-body-medium min-w-0 flex-1 truncate text-text-primary">{project.name}</span>
          <span className="type-caption shrink-0 pr-1 text-text-faint group-focus-within:hidden group-hover:hidden">{project.meta || (!open && count ? String(count) : "")}</span>
        </ToggleArea>
        {project.project ? (
          <NewButton label={`New in ${project.name}`} computer={computer} project={{ ...project.project, name: project.name }} className="hidden! group-focus-within:flex! group-hover:flex!" />
        ) : null}
      </div>
      {open ? project.kinds.map((kinds) => (
        <KindSection key={kinds.kind} parent={`project:${project.id}`} group={kinds} computer={computer} level={1} {...(project.project ? { project: project.project } : {})} />
      )) : null}
    </>
  );
}

/** The chevron + label part of a group row: a toggle button, or plain text when there is nothing to show. */
function ToggleArea({ empty, open, onToggle, children }: { empty: boolean; open: boolean; onToggle(): void; children: ReactNode }) {
  const className = "flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-2 text-left";
  if (empty) return <div className={className}>{children}</div>;
  return <button type="button" aria-expanded={open} onClick={onToggle} className={className}>{children}</button>;
}

const KIND_LAUNCH: Record<SessionKind, LaunchKind> = { terminals: "terminal", chats: "chat", agents: "agent" };
const KIND_NEW: Record<SessionKind, string> = { terminals: "New terminal", chats: "New chat", agents: "New agent" };

/** Terminals / Chats / Agents under a project (level 1) or straight under a computer (level 0). */
function KindSection({ parent, group, computer, level, project }: {
  parent: string; group: KindGroup; computer: string; level: 0 | 1; project?: { id: string; cwd: string };
}) {
  const client = useClient();
  const [open, toggle] = useGroupOpen(`kind:${parent}:${group.kind}`);
  const [expanded, toggleExpanded] = useGroupOpen(`more:${parent}:${group.kind}`, false);
  const { shown, hidden } = visibleRows(group.rows, expanded);
  const pad = level === 0 ? 8 : 22;
  return (
    <>
      <div className="group flex h-6 w-full shrink-0 items-center rounded-md pr-1 hover:bg-sidebar-hover" style={{ paddingLeft: pad }}>
        <button type="button" aria-expanded={open} onClick={toggle} className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md text-left">
          <Icon icon={open ? ChevronDown : ChevronRight} size={12} className="shrink-0 text-text-faint" />
          <span className="type-caption-medium text-text-muted">{KIND_LABEL[group.kind]}</span>
          <span className="type-caption text-text-faint">{group.rows.length}</span>
        </button>
        <IconButton
          icon={Plus}
          label={KIND_NEW[group.kind]}
          className="hidden! group-focus-within:flex! group-hover:flex!"
          onClick={() => launch(client, { kind: KIND_LAUNCH[group.kind], computer, project: project ? { id: project.id, cwd: project.cwd } : null, split: false })}
        />
      </div>
      {open ? shown.map((row) => <SessionItem key={row.id} row={row} indent={pad + 14} terminal={group.kind === "terminals"} />) : null}
      {open && (hidden > 0 || expanded) && group.rows.length > 9 ? (
        <button
          type="button"
          onClick={toggleExpanded}
          className="type-caption flex h-6 w-full shrink-0 items-center rounded-md pr-2 text-left text-text-faint hover:bg-sidebar-hover hover:text-text-muted"
          style={{ paddingLeft: pad + 36 }}
        >
          {expanded ? "Show less" : `Show ${hidden} more`}
        </button>
      ) : null}
    </>
  );
}

function AddProjectRow({ computer }: { computer: string }) {
  return (
    <button type="button" onClick={() => openAddProject(computer)} className="flex h-7 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-text-faint hover:bg-sidebar-hover hover:text-text-muted">
      <span className="size-3 shrink-0" aria-hidden />
      <Icon icon={FolderPlus} size={14} className="shrink-0" />
      <span className="type-body">Add project</span>
    </button>
  );
}

function ChatsSection({ chats }: { chats: readonly SessionRow[] }) {
  const run = useRunCommand();
  const [open, toggle] = useGroupOpen("chats");
  return (
    <div className="flex max-h-[40%] shrink-0 flex-col gap-px border-t border-border-default pt-1.5">
      <SectionHeader
        label="Chats"
        count={String(chats.length)}
        filter={<IconButton icon={ListFilter} label="Search chats" onClick={() => run("chat.filter")} />}
        onAdd={() => run("chat.new")}
        addLabel="New chat"
        open={open}
        onToggle={toggle}
      />
      {open ? <div className="flex min-h-0 flex-col gap-px overflow-y-auto">{chats.map((row) => <SessionItem key={row.id} row={row} indent={22} terminal={false} />)}</div> : null}
    </div>
  );
}

const META_TONE = { faint: "type-caption text-text-faint", "needs-you": "type-caption-medium text-tint-text-needs-you", failed: "type-caption text-tint-text-failed", working: "type-caption text-tint-text-working" } as const;

/** The row being dragged (dataTransfer can't be read during dragover). */
let dragging: string | null = null;

function SessionItem({ row, indent, terminal }: { row: SessionRow; indent: number; terminal: boolean }) {
  const client = useClient();
  const activeTitle = useWorkspace((state) => state.tabs.find((tab) => tab.id === state.activeTabId)?.title);
  const selected = row.selected ?? activeTitle === row.title;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [dropping, setDropping] = useState(false);
  const live = terminal && rowTarget(row.id) !== null;

  const onContextMenu = (event: MouseEvent) => {
    // A chat row opens the chat menu (L10.1); a live terminal row its own.
    if (openChatRowMenu(row.id, { x: event.clientX, y: event.clientY })) { event.preventDefault(); return; }
    if (!live) return;
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY });
  };
  const dnd = live ? {
    draggable: true,
    onDragStart: (event: DragEvent) => { dragging = row.id; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", row.title); },
    onDragEnd: () => { dragging = null; setDropping(false); },
    onDragOver: (event: DragEvent) => {
      if (!dragging || !canReorder(dragging, row.id)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setDropping(true);
    },
    onDragLeave: () => setDropping(false),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      setDropping(false);
      const from = dragging;
      dragging = null;
      if (from && canReorder(from, row.id)) void reorderRow(shellContext(client), from, row.id);
    },
  } : {};

  return (
    <>
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={() => row.open(shellContext(client))}
        onContextMenu={onContextMenu}
        {...dnd}
        className={cx(
          "flex h-7 w-full shrink-0 items-center gap-2 rounded-md pr-2 text-left transition-colors duration-100",
          selected ? "bg-sidebar-selected" : "hover:bg-sidebar-hover",
          row.status === "offline" && "opacity-60",
          dropping && "shadow-[inset_0_2px_0_var(--border-strong)]",
        )}
        style={{ paddingLeft: indent }}
      >
        <StatusGlyph status={row.status} />
        <GlyphIcon glyph={row.icon} size={14} className="shrink-0 text-text-muted" />
        <span className="type-body min-w-0 flex-1 truncate text-text-primary">{row.title}</span>
        {row.meta ? <span className={cx("shrink-0 whitespace-nowrap", META_TONE[row.metaTone ?? "faint"])}>{row.meta}</span> : null}
      </button>
      {menu ? <TerminalRowMenu rowId={row.id} at={menu} onClose={() => setMenu(null)} /> : null}
    </>
  );
}
