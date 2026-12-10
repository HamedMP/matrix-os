import { ChevronLeft, ChevronRight } from "lucide-react";
import { Fragment, useEffect, useMemo, useState, type RefObject } from "react";
import type { NewTabAction } from "@/platform/feature";
import { withThisMac } from "@/features/terminals/local";
import { useClient } from "@/platform/client";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { ComputerMark, GlyphIcon, Icon, MenuItem, MenuLabel, MenuSeparator, Popover } from "@matrix-os/studio-ui";
import { useComputerFilter } from "./computer-filter";
import { newMenuGroups } from "./new-menu";

/**
 * "+" in the tab bar and on computer and project rows: the New… menu (Figma L7.1 `3184:125248`). Pick the computer, then what to make or open.
 * With one computer (or a preset one) it goes straight to the actions.
 */
export function NewTabPicker({ anchor, open, onClose, computer: preset, place, runAction }: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose(): void;
  computer?: string;
  /** Shown under the computer when the menu belongs to a project row ("in matrix-os"). */
  place?: string;
  /** Lets the opener run an action itself (a project row starts sessions in its project). True = handled. */
  runAction?(action: NewTabAction, computer: string): boolean;
}) {
  const client = useClient();
  const { computers: inventory } = useComputers();
  // The same computers the sidebar lists (This Mac in the desktop app).
  const computers = useMemo(() => withThisMac(inventory), [inventory]);
  const filter = useComputerFilter((state) => state.slot);
  const activeComputer = useWorkspace((state) => state.tabs.find((tab) => tab.id === state.activeTabId)?.computer ?? null);
  const single = computers.length === 1 ? computers[0]!.slot : undefined;
  // Figma L7.1: the "+" opens straight on the actions, on the computer you work on (the active tab's,
  // else the sidebar's, else Main). The computer chip above them switches to another one.
  const usable = (slot: string | null | undefined) => (slot && computers.some((computer) => computer.slot === slot && computer.health !== "offline") ? slot : undefined);
  const fallback = usable(activeComputer) ?? usable(filter) ?? usable("primary");
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  // "Open" (Files, Browser, Mail …) stays one row until asked for: the menu reads like Figma L7.1.
  const [showOpen, setShowOpen] = useState(false);
  useEffect(() => { if (open) { setChosen(preset ?? single ?? fallback); setShowOpen(false); } }, [open, preset, single, fallback]);
  const target = computers.find((candidate) => candidate.slot === chosen);

  return (
    <Popover anchor={anchor} open={open} onClose={onClose} label="New tab" width={260} side={preset ? "right" : "bottom"}>
      {!target ? (
        <>
          <MenuLabel>New tab on</MenuLabel>
          {computers.length === 0 ? <div className="type-small px-2 py-1.5 text-text-muted">No computers yet</div> : null}
          {computers.map((computer) => (
            <MenuItem
              key={computer.slot}
              selected={computer.slot === filter}
              disabled={computer.health === "offline"}
              onSelect={() => setChosen(computer.slot)}
              lead={<ComputerMark identity={computer.identity} />}
              trail={<span className="type-caption text-text-faint">{computer.health === "offline" ? "offline" : ""}</span>}
            >
              {computer.label}
            </MenuItem>
          ))}
        </>
      ) : (
        <>
          <div className="flex items-center gap-1.5 px-1 pt-1 pb-1">
            {!preset && !single ? (
              <button type="button" title="Choose another computer" onClick={() => setChosen(undefined)} className="flex min-w-0 items-center gap-1.5 rounded-[4px] py-0.5 pr-1.5 pl-0.5 text-text-muted hover:bg-surface-hover">
                <Icon icon={ChevronLeft} size={14} className="shrink-0" />
                <ComputerMark identity={target.identity} />
                <span className="type-small-medium truncate">{target.label}</span>
              </button>
            ) : (
              <>
                <ComputerMark identity={target.identity} />
                <span className="type-small-medium truncate text-text-muted">{target.label}</span>
              </>
            )}
            {place ? <span className="type-caption min-w-0 truncate text-text-faint">in {place}</span> : null}
          </div>
          {registry.newTab.length === 0 ? <div className="type-small px-2 py-1.5 text-text-muted">Nothing to open yet</div> : null}
          {newMenuGroups(registry.newTab).map((group) => (
            <Fragment key={group.id}>
              <MenuSeparator />
              {group.id === "open" && !showOpen ? (
                <MenuItem onSelect={() => setShowOpen(true)} lead={<Icon icon={ChevronRight} size={14} className="text-text-muted" />} trail={<span className="type-caption text-text-faint">{group.items.length}</span>}>
                  Open…
                </MenuItem>
              ) : null}
              {group.label && (group.id !== "open" || showOpen) ? <MenuLabel>{group.label}</MenuLabel> : null}
              {(group.id !== "open" || showOpen ? group.items : []).map(({ action, label }) => (
                <MenuItem
                  key={action.id}
                  onSelect={() => { onClose(); if (!runAction?.(action, target.slot)) action.run(shellContext(client), target.slot); }}
                  lead={<GlyphIcon glyph={action.icon} size={14} className="text-text-muted" />}
                  trail={action.hint ? <span className="type-caption text-text-faint">{action.hint}</span> : null}
                >
                  {label}
                </MenuItem>
              ))}
            </Fragment>
          ))}
        </>
      )}
    </Popover>
  );
}
