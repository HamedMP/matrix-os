import { useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Lock } from "lucide-react";
import { Switch } from "../primitives/Switch.js";
import type { RailLayout } from "../model/rail-layout.js";
import type { RailItem } from "../registry/registries.js";

export interface RailCustomizePanelProps {
  layout: RailLayout<RailItem>;
  /** Studio, shown locked above the movable items. */
  studio: RailItem | undefined;
  ready: boolean;
  error: string | null;
  onPin: (id: string, pinned: boolean) => void;
  onMove: (id: string, toIndex: number) => void;
  onReset: () => void;
  onDismissError: () => void;
}

function LockedRow({ item }: { item: RailItem }) {
  return (
    <li className="st-rail-picker-row" aria-label={item.label} data-locked="true">
      <span className="st-rail-picker-grip" data-empty="true" aria-hidden />
      <item.icon aria-hidden strokeWidth={1.75} />
      <span className="st-rail-picker-name">{item.label}</span>
      <Lock className="st-rail-picker-lock" role="img" aria-label={`${item.label} is always pinned`} strokeWidth={1.75} />
    </li>
  );
}

interface ItemRowProps {
  item: RailItem;
  pinned: boolean;
  ready: boolean;
  index: number;
  dragging: string | null;
  onPin: (id: string, pinned: boolean) => void;
  onMove: (id: string, toIndex: number) => void;
  onDragStart: (id: string | null) => void;
}

function ItemRow({ item, pinned, ready, index, dragging, onPin, onMove, onDragStart }: ItemRowProps) {
  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>) => {
    if (!pinned || !event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    onMove(item.id, index + (event.key === "ArrowUp" ? -1 : 1));
  };
  const onDrop = (event: DragEvent<HTMLLIElement>) => {
    event.preventDefault();
    if (dragging && dragging !== item.id) onMove(dragging, index);
    onDragStart(null);
  };
  return (
    <li
      className="st-rail-picker-row"
      aria-label={item.label}
      tabIndex={pinned ? 0 : undefined}
      draggable={pinned && ready}
      data-dragging={dragging === item.id ? "true" : undefined}
      onKeyDown={onKeyDown}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        onDragStart(item.id);
      }}
      onDragEnd={() => onDragStart(null)}
      onDragOver={(event) => { if (pinned && dragging) event.preventDefault(); }}
      onDrop={pinned ? onDrop : undefined}
    >
      <span className="st-rail-picker-grip" data-empty={pinned ? undefined : "true"} aria-hidden />
      <item.icon aria-hidden strokeWidth={1.75} />
      <span className="st-rail-picker-name">{item.label}</span>
      <Switch checked={pinned} label={item.label} disabled={!ready} onCheckedChange={(next) => onPin(item.id, next)} />
    </li>
  );
}

/** Figma "Customize the rail · popover" `3453:239544`: Pinned, Not pinned, Drag to reorder, Reset. */
export function RailCustomizePanel({ layout, studio, ready, error, onPin, onMove, onReset, onDismissError }: RailCustomizePanelProps) {
  const [dragging, setDragging] = useState<string | null>(null);
  return (
    <>
      <div className="st-rail-picker-header">Customize the rail</div>
      <div className="st-menu-label">Pinned</div>
      <ul className="st-rail-picker-list" aria-label="Pinned">
        {studio ? <LockedRow item={studio} /> : null}
        {layout.movable.map((item, index) => (
          <ItemRow key={item.id} item={item} pinned ready={ready} index={index} dragging={dragging} onPin={onPin} onMove={onMove} onDragStart={setDragging} />
        ))}
        {layout.settings ? <LockedRow item={layout.settings} /> : null}
      </ul>
      {layout.unpinned.length > 0 ? (
        <>
          <div className="st-menu-separator" role="separator" />
          <div className="st-menu-label">Not pinned</div>
          <ul className="st-rail-picker-list" aria-label="Not pinned">
            {layout.unpinned.map((item, index) => (
              <ItemRow key={item.id} item={item} pinned={false} ready={ready} index={index} dragging={dragging} onPin={onPin} onMove={onMove} onDragStart={setDragging} />
            ))}
          </ul>
        </>
      ) : null}
      {error ? (
        <p className="st-rail-picker-error" role="alert">
          {error}
          <button type="button" className="st-rail-picker-link" onClick={onDismissError}>Dismiss</button>
        </p>
      ) : null}
      <div className="st-menu-separator" role="separator" />
      <div className="st-rail-picker-footer">
        <span>Drag to reorder</span>
        <button type="button" className="st-rail-picker-link" disabled={!ready} onClick={onReset}>Reset</button>
      </div>
    </>
  );
}

/** Wraps the More rail button: it opens the picker anchored beside the rail. */
export function RailCustomizePopover({ trigger, children }: { trigger: ReactNode; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="st-menu st-rail-picker" side="right" align="start" sideOffset={8} collisionPadding={8} aria-label="Customize the rail">
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
