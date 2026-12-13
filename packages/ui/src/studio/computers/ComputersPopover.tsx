import * as Popover from "@radix-ui/react-popover";
import { useEffect, type ReactNode } from "react";
import { LayoutGrid, Plus, Settings } from "lucide-react";
import { Button } from "../../Button.js";
import { MachineChip } from "../primitives/MachineChip.js";
import type { StudioComputerIconKind } from "../icon-map.js";
import type { MachineConnection } from "../primitives/primitive-model.js";

export interface PopoverComputer {
  id: string;
  label: string;
  kind: StudioComputerIconKind;
  connection: MachineConnection;
  meta: string;
  version?: string;
  stale?: boolean;
}

export interface ComputersPopoverProps {
  computers: readonly PopoverComputer[];
  trigger: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Refreshes the list when the popover opens (ENG-736); shown rows stay while it loads. */
  onRefresh: () => void;
  onOpenComputer: (id: string) => void;
  onReconnect: (id: string) => void;
  onAddComputer?: () => void;
  /** Shows every computer's work at once (the sidebar's All scope). */
  onShowAll?: () => void;
  /** Opens Settings › Computers. */
  onManage?: () => void;
}

/** Figma 3f.1 Computers popover `3046:8521`: opened from the status bar fleet segment (R11). */
export function ComputersPopover({ computers, trigger, open, onOpenChange, onRefresh, onOpenComputer, onReconnect, onAddComputer, onShowAll, onManage }: ComputersPopoverProps) {
  const run = (action: () => void) => () => { action(); onOpenChange(false); };
  useEffect(() => {
    if (open) onRefresh();
  }, [open, onRefresh]);
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="st-root st-menu st-computers-popover" side="top" align="start" sideOffset={6} aria-label="Computers">
          <div className="st-menu-label">{computers.length === 0 ? "No computers yet" : `Computers · ${computers.length}`}</div>
          <ul className="st-computers-list">
            {computers.map((computer) => (
              <li key={computer.id} className="st-computers-item">
                <MachineChip name={computer.label} kind={computer.kind} connection={computer.connection} stale={computer.stale} />
                <span className="st-row-meta">{computer.meta}{computer.version ? ` · ${computer.version}` : ""}</span>
                <span className="st-section-header-spacer" />
                {computer.connection === "offline" || computer.connection === "unavailable" ? (
                  <Button tone="studio" variant="ghost" size="sm" onClick={() => onReconnect(computer.id)}>Reconnect</Button>
                ) : null}
                <Button tone="studio" variant="ghost" size="sm" onClick={() => { onOpenComputer(computer.id); onOpenChange(false); }}>Open in tab</Button>
              </li>
            ))}
          </ul>
          {onAddComputer || onShowAll || onManage ? (
            <div className="st-computers-footer">
              {onAddComputer ? <Button tone="studio" variant="ghost" size="sm" onClick={run(onAddComputer)}><Plus aria-hidden />Add a computer</Button> : null}
              <span className="st-section-header-spacer" />
              {onShowAll ? <Button tone="studio" variant="ghost" size="sm" onClick={run(onShowAll)}><LayoutGrid aria-hidden />All computers</Button> : null}
              {onManage ? <Button tone="studio" variant="ghost" size="sm" onClick={run(onManage)}><Settings aria-hidden />Manage computers</Button> : null}
            </div>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
