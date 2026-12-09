import { ChevronDown, ChevronRight, Cloud, HardDrive, Laptop, Layers, ListFilter, Monitor, Plus, Search, Server } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { useClient } from "@/platform/client";
import type { ComputerKind, StudioComputer } from "@/platform/computers";
import type { SessionRow } from "@/platform/feature";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { useComputerFilter } from "@/shell/computer-filter";
import { NewTabPicker } from "@/shell/NewTabPicker";
import { useRunCommand } from "@/shell/commands";
import { IconButton, Kbd } from "@/ui/controls";
import { GlyphIcon, Icon } from "@/ui/icons";
import { Dot, Spinner, StatusGlyph } from "@/ui/status";
import { fixtureActive } from "@/platform/launch";
import { FIXTURE_STATUS } from "./fixtures";
import { buildSessionTree, countStatuses } from "./tree";
import { useAllSessionRows } from "./use-sessions";

/** Studio/Sidebar "all computers" (3088:39760): search, Computers pane, sessions grouped by computer, Chats. */
export function StudioSidebar() {
  const { computers, status } = useComputers();
  const rows = useAllSessionRows();
  const only = useComputerFilter((state) => state.slot);
  const setOnly = useComputerFilter((state) => state.set);
  const tree = buildSessionTree(computers, rows, only);
  const totals = countStatuses(rows.filter((row) => row.computer !== null));
  const running = fixtureActive("figma") ? FIXTURE_STATUS.running : totals.running;
  const run = useRunCommand();
  const onlyComputer = computers.find((computer) => computer.slot === only);

  return (
    <div className="flex h-full flex-col gap-px overflow-hidden px-2 pt-0.5 pb-2">
      <SearchField onOpen={() => run("palette.open")} />

      <div className="flex flex-col gap-px">
        <SectionHeader label="Computers" count={String(computers.length)} onFilter={() => run("computers.filter")} onAdd={() => run("computers.add")} addLabel="Bring a computer" />
        <Row selected={only === null} onClick={() => setOnly(null)} lead={<Icon icon={Layers} size={16} className="text-text-muted" />}
          label="All computers" strong meta={running ? `${running} running` : ""} />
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
            meta={computer.meta}
          />
        ))}
      </div>

      <div className="flex h-[11px] shrink-0 items-center justify-center" aria-hidden>
        <div className="h-[3px] w-7 rounded-[2px] bg-border-strong" />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto">
        <div className="flex h-7 shrink-0 items-center gap-1.5 pr-1 pl-2">
          <span className="type-small-medium max-w-full shrink-0 truncate whitespace-nowrap text-text-primary">{onlyComputer ? onlyComputer.label : "All computers"}</span>
          <span className="type-caption min-w-0 truncate whitespace-nowrap text-text-faint">{onlyComputer ? "" : "grouped by computer"}</span>
          <div className="min-w-px flex-1" />
          <IconButton icon={ListFilter} label="Filter sessions" onClick={() => run("sessions.filter")} />
        </div>
        {tree.computers.map((group) => <ComputerSection key={group.computer.slot} group={group} />)}
      </div>

      {tree.chats.length > 0 ? (
        <div className="flex shrink-0 flex-col gap-px border-t border-border-default pt-1.5">
          <SectionHeader label="Chats" count={String(tree.chats.length)} onFilter={() => run("chat.filter")} onAdd={() => run("chat.new")} addLabel="New chat" />
          {tree.chats.map((row) => <SessionItem key={row.id} row={row} />)}
        </div>
      ) : null}
    </div>
  );
}

function leadIcon(kind: ComputerKind, health: StudioComputer["health"]): LucideIcon {
  if (kind === "cloud") return Cloud;
  if (kind === "this-mac") return Laptop;
  if (kind === "offline-laptop" || health === "offline") return HardDrive;
  return Server;
}

function treeIcon(kind: ComputerKind): LucideIcon {
  return kind === "cloud" ? Monitor : kind === "this-mac" ? Laptop : Server;
}

function HealthDot({ computer }: { computer: StudioComputer }) {
  return <Dot tone={computer.health === "online" ? "done" : computer.health === "offline" ? "idle" : "working"} />;
}

function SearchField({ onOpen }: { onOpen(): void }) {
  return (
    <button type="button" onClick={onOpen} className="flex h-7 w-full shrink-0 items-center gap-1.5 rounded-md bg-sidebar-hover pr-1.5 pl-2 text-left">
      <Icon icon={Search} size={14} className="text-text-muted" />
      <span className="type-body min-w-0 flex-1 text-text-muted">Search</span>
      <Kbd>⌘K</Kbd>
    </button>
  );
}

function SectionHeader({ label, count, onFilter, onAdd, addLabel }: { label: string; count: string; onFilter(): void; onAdd(): void; addLabel: string }) {
  return (
    <div className="flex h-7 shrink-0 items-center gap-1.5 pr-1 pl-2">
      <span className="type-small-medium text-text-muted">{label}</span>
      <span className="type-caption text-text-faint">{count}</span>
      <div className="min-w-px flex-1" />
      <IconButton icon={ListFilter} label={`Filter ${label.toLowerCase()}`} onClick={onFilter} />
      <IconButton icon={Plus} label={addLabel} onClick={onAdd} />
    </div>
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
      className={`flex h-7 w-full shrink-0 items-center gap-2 rounded-md px-2 py-[5px] text-left transition-colors duration-100 ${selected ? "bg-sidebar-selected" : "hover:bg-sidebar-hover"} ${dim ? "opacity-60" : ""}`}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">{lead}</span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className={`${strong ? "type-body-medium" : "type-body"} truncate text-text-primary`}>{label}</span>
        {badge}
      </span>
      {meta ? <span className="type-caption shrink-0 whitespace-nowrap text-text-faint">{meta}</span> : null}
    </button>
  );
}

function ComputerSection({ group }: { group: ReturnType<typeof buildSessionTree>["computers"][number] }) {
  const { computer } = group;
  const [open, setOpen] = useState(computer.health !== "offline");
  const plus = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState(false);
  const reconnecting = computer.health === "reconnecting";
  return (
    <>
      <div className={`group flex h-7 shrink-0 items-center gap-[7px] rounded-md pr-1 pl-1.5 hover:bg-sidebar-hover ${computer.health === "offline" ? "opacity-60" : ""}`}>
        <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="flex min-w-0 shrink-0 items-center gap-[7px] text-left">
          <Icon icon={open ? ChevronDown : ChevronRight} size={12} className="shrink-0 text-text-muted" />
          <Icon icon={treeIcon(computer.kind)} size={14} className="shrink-0 text-text-primary" />
          <span className="type-body-medium truncate text-text-primary">{computer.label}</span>
        </button>
        {reconnecting ? <Spinner size={12} /> : computer.health === "offline" ? <StatusGlyph status="offline" /> : <Dot tone="done" />}
        {computer.meta ? <span className={`type-caption shrink-0 whitespace-nowrap ${reconnecting ? "text-tint-text-working" : "text-text-faint"}`}>{computer.meta}</span> : null}
        <div className="min-w-px flex-1" />
        <IconButton ref={plus} icon={Plus} label={`New tab on ${computer.label}`} onClick={() => setPicker((value) => !value)} />
        <NewTabPicker anchor={plus} open={picker} onClose={() => setPicker(false)} computer={computer.slot} />
      </div>
      {open ? (
        <>
          {group.projects.map((project) => (
            <ProjectSection key={project.id} name={project.name} letter={project.letter} meta={project.meta} rows={project.rows} />
          ))}
          {group.loose.map((row) => <SessionItem key={row.id} row={row} />)}
        </>
      ) : null}
    </>
  );
}

function ProjectSection({ name, letter, meta, rows }: { name: string; letter: string; meta: string; rows: SessionRow[] }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="flex h-7 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left hover:bg-sidebar-hover">
        <Icon icon={open ? ChevronDown : ChevronRight} size={12} className="shrink-0 text-text-muted" />
        <span className="type-caption-medium flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-border-default bg-surface-base text-text-primary">{letter}</span>
        <span className="type-body-medium min-w-0 flex-1 truncate text-text-primary">{name}</span>
        <span className="type-caption shrink-0 text-text-faint">{meta}</span>
      </button>
      {open ? rows.map((row) => <SessionItem key={row.id} row={row} />) : null}
    </>
  );
}

const META_TONE = { faint: "type-caption text-text-faint", "needs-you": "type-caption-medium text-tint-text-needs-you", failed: "type-caption text-tint-text-failed", working: "type-caption text-tint-text-working" } as const;

function SessionItem({ row }: { row: SessionRow }) {
  const client = useClient();
  const activeTitle = useWorkspace((state) => state.tabs.find((tab) => tab.id === state.activeTabId)?.title);
  const selected = row.selected ?? activeTitle === row.title;
  return (
    <button
      type="button"
      aria-current={selected || undefined}
      onClick={() => row.open(shellContext(client))}
      className={`flex h-7 w-full shrink-0 items-center gap-2 rounded-md pr-2 pl-[22px] text-left transition-colors duration-100 ${selected ? "bg-sidebar-selected" : "hover:bg-sidebar-hover"}`}
    >
      <StatusGlyph status={row.status} />
      <GlyphIcon glyph={row.icon} size={14} className="shrink-0 text-text-muted" />
      <span className="type-body min-w-0 flex-1 truncate text-text-primary">{row.title}</span>
      {row.meta ? <span className={`shrink-0 whitespace-nowrap ${META_TONE[row.metaTone ?? "faint"]}`}>{row.meta}</span> : null}
    </button>
  );
}
