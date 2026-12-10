import { HardDrive, Laptop, Monitor, Plus, Search, Server, Settings } from "lucide-react";
import { useState, type RefObject } from "react";
import type { StudioComputer } from "@/platform/computers";
import { useWorkspace } from "@/platform/workspace";
import { cx, Dot, Icon, MenuSeparator, Pill, Popover, Spinner } from "@matrix-os/studio-ui";
import { useComputerFilter } from "./computer-filter";
import { useRunCommand } from "./commands";

/**
 * 3f.1 Computers popover (Figma `3046:8521`), opened from the status bar's "N computers": 340 wide,
 * a plain search row, 44px computer rows (28px icon tile, name + Matrix pill, one detail line, state dot),
 * then Add computer… and Manage computers. Picking a computer scopes the Studio sidebar to it.
 */
export function ComputersPopover({ anchor, open, onClose, computers }: {
  anchor: RefObject<HTMLElement | null>; open: boolean; onClose(): void; computers: readonly StudioComputer[];
}) {
  const [query, setQuery] = useState("");
  const run = useRunCommand();
  const only = useComputerFilter((state) => state.slot);
  const text = query.trim().toLowerCase();
  const shown = text ? computers.filter((computer) => computer.label.toLowerCase().includes(text)) : computers;
  const close = () => { setQuery(""); onClose(); };
  const pick = (slot: string) => {
    useComputerFilter.getState().set(slot);
    useWorkspace.getState().setRail("studio");
    close();
  };
  return (
    <Popover anchor={anchor} open={open} onClose={close} side="top" width={340} label="Computers" role="menu">
      <label className="flex h-8 items-center gap-2 rounded-sm pr-2.5 pl-2.5 text-text-muted">
        <Icon icon={Search} size={14} className="shrink-0" />
        <input
          type="search"
          placeholder="Search computers…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Search computers"
          spellCheck={false}
          className="type-body min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-muted [&::-webkit-search-cancel-button]:hidden"
        />
      </label>
      <div className="mt-1.5 flex max-h-[320px] flex-col gap-px overflow-y-auto">
        {shown.map((computer) => (
          <button
            key={computer.slot}
            type="button"
            role="menuitem"
            aria-current={only === computer.slot || undefined}
            onClick={() => pick(computer.slot)}
            className={cx(
              "flex h-11 w-full shrink-0 items-center gap-2.5 rounded-md pr-3.5 pl-2.5 text-left hover:bg-sidebar-hover",
              only === computer.slot && "bg-sidebar-selected",
              computer.health === "offline" && "opacity-60",
            )}
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-surface-sunken text-text-muted">
              <Icon icon={kindIcon(computer)} size={14} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-px">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="type-body-medium truncate text-text-primary">{computer.label}</span>
                {computer.slot === "primary" ? <Pill tone="brand">Matrix</Pill> : null}
              </span>
              <span className="type-caption truncate text-text-faint">{subtitle(computer)}</span>
            </span>
            <span className="flex size-3.5 shrink-0 items-center justify-center">
              {computer.health === "reconnecting" ? <Spinner size={12} /> : <Dot tone={computer.health === "online" ? "done" : "idle"} ring={computer.health === "offline"} />}
            </span>
          </button>
        ))}
        {shown.length === 0 ? <div className="type-caption px-2.5 py-1.5 text-text-faint">No computer matches</div> : null}
      </div>
      <MenuSeparator />
      <button type="button" role="menuitem" onClick={() => { close(); run("computers.add"); }} className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left hover:bg-sidebar-hover">
        <Icon icon={Plus} size={14} className="shrink-0 text-text-muted" />
        <span className="type-body text-text-primary">Add computer…</span>
      </button>
      <button type="button" role="menuitem" onClick={() => { close(); run("computers.manage"); }} className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left hover:bg-sidebar-hover">
        <Icon icon={Settings} size={14} className="shrink-0 text-text-muted" />
        <span className="type-body text-text-primary">Manage computers</span>
      </button>
    </Popover>
  );
}

function kindIcon(computer: StudioComputer) {
  if (computer.kind === "this-mac") return Laptop;
  if (computer.kind === "offline-laptop") return HardDrive;
  if (computer.slot === "primary") return Monitor;
  return Server;
}

function subtitle(computer: StudioComputer): string {
  const where = computer.kind === "this-mac" ? "local" : computer.kind === "ssh" ? "ssh" : computer.slot === "primary" ? "Matrix cloud" : "owned";
  if (computer.health === "offline") return computer.meta ? `Offline · last seen ${computer.meta}` : "Offline";
  if (computer.health === "reconnecting") return /^retry \d+$/.test(computer.meta) ? `Reconnecting… attempt ${computer.meta.slice(6)}` : "Reconnecting…";
  return computer.meta && computer.meta !== where ? `${computer.meta} · ${where}` : where;
}
