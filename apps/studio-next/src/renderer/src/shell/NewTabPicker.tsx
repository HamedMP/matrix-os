import { ChevronLeft } from "lucide-react";
import { useEffect, useState, type RefObject } from "react";
import { useClient } from "@/platform/client";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { ComputerMark } from "@/ui/computer-mark";
import { GlyphIcon, Icon } from "@/ui/icons";
import { MenuDivider, MenuItem, MenuLabel, Popover } from "@/ui/popover";
import { useComputerFilter } from "./computer-filter";

/**
 * "+" in the tab bar (and on computer rows): pick the computer, then what to open.
 * With one computer (or a preset one) it goes straight to the actions.
 */
export function NewTabPicker({ anchor, open, onClose, computer: preset }: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose(): void;
  computer?: string;
}) {
  const client = useClient();
  const { computers } = useComputers();
  const filter = useComputerFilter((state) => state.slot);
  const single = computers.length === 1 ? computers[0]!.slot : undefined;
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  useEffect(() => { if (open) setChosen(preset ?? single); }, [open, preset, single]);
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
              <button type="button" aria-label="Back to computers" onClick={() => setChosen(undefined)} className="flex size-5 items-center justify-center rounded-[4px] text-text-muted hover:bg-surface-hover">
                <Icon icon={ChevronLeft} size={14} />
              </button>
            ) : null}
            <ComputerMark identity={target.identity} />
            <span className="type-small-medium truncate text-text-muted">{target.label}</span>
          </div>
          <MenuDivider />
          {registry.newTab.length === 0 ? <div className="type-small px-2 py-1.5 text-text-muted">Nothing to open yet</div> : null}
          {registry.newTab.map((action) => (
            <MenuItem
              key={action.id}
              onSelect={() => { onClose(); action.run(shellContext(client), target.slot); }}
              lead={<GlyphIcon glyph={action.icon} size={14} className="text-text-muted" />}
              trail={action.hint ? <span className="type-caption text-text-faint">{action.hint}</span> : null}
            >
              {action.label}
            </MenuItem>
          ))}
        </>
      )}
    </Popover>
  );
}
