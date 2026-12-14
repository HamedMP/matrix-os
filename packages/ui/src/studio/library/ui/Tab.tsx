"use client";

import { Pin, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from "react";
import { ContextMenu } from "./Menu";
import { Icon } from "./shared";
import { tabActions, type TabActions } from "./TabActions";
import "./ui.css";

export interface TabItem extends TabActions {
  id: string;
  title: string;
  focusId?: string;
  label?: string;
  description?: string;
  detail?: ReactNode;
  tooltip?: string;
  mark?: ReactNode;
  accessory?: ReactNode;
  selected?: boolean;
  preview?: boolean;
  disabled?: boolean;
  privateTitle?: boolean;
  onSelect: () => void;
}

interface TabStripProps {
  items: readonly TabItem[];
  orientation?: "horizontal" | "vertical";
  label: string;
  modifier: string;
  hintKind: "place" | "session";
  showHints?: boolean;
  onMoveTab: (id: string, destination: string) => void;
  trailing?: ReactNode;
}

export function TabStrip({ items, orientation = "horizontal", label, modifier, hintKind, showHints, onMoveTab, trailing }: TabStripProps) {
  const vertical = orientation === "vertical";
  const strip = useRef<HTMLElement>(null);
  const stripId = useId();
  const active = items.findIndex(tab => tab.selected);
  useEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active, items.length]);
  const [dragged, setDragged] = useState<string>();
  const [target, setTarget] = useState<string>();
  const clear = () => { setDragged(undefined); setTarget(undefined); };
  return (
    <nav ref={strip} aria-label={label} className="st-lib-strip" data-axis={orientation} data-hint-kind={hintKind} data-hints={showHints || undefined}
      role="tablist" aria-orientation={orientation} onKeyDown={event => {
        if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "tab" || !items.length) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const current = buttons.findIndex(button => button === event.target);
        const previous = vertical ? "ArrowUp" : "ArrowLeft";
        const next = vertical ? "ArrowDown" : "ArrowRight";
        const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
          : event.key === previous ? (current + buttons.length - 1) % buttons.length
          : event.key === next ? (current + 1) % buttons.length : -1;
        if (index < 0) return;
        event.preventDefault();
        buttons[index]?.focus();
        items[index]?.onSelect();
      }}>
      {items.map((item, index) => {
        const forward = items.findIndex(tab => tab.id === dragged) < index;
        const dropSide = item.id === target && (vertical ? (forward ? "bottom" : "top") : (forward ? "right" : "left"));
        const shortcut = index < 9 ? ` · ${modifier}${index + 1}` : "";
        const close = `Close ${item.title}`;
        function drop(event: DragEvent) {
          if (!dragged || dragged === item.id) return;
          event.preventDefault();
          onMoveTab(dragged, item.id);
          clear();
        }
        return (
          <ContextMenu key={item.id} label={item.title} sections={tabActions(item, vertical)} privateLabel={item.privateTitle}>
            <div className={item.privateTitle ? "st-lib-tab ph-no-capture" : "st-lib-tab"}
              data-active={item.selected || undefined} data-preview={item.preview || undefined}
              data-drop={dropSide || undefined} draggable={Boolean(item.onClose)}
              onDragStart={event => {
                if (!item.onClose) return;
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", String(index));
                setDragged(item.id);
              }}
              onDragOver={event => {
                if (!item.onClose || !dragged || dragged === item.id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setTarget(item.id);
              }}
              onDragLeave={event => {
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setTarget(undefined);
              }}
              onDrop={drop} onDragEnd={clear}>
              <button type="button" id={item.focusId ?? `${stripId}-${index}`} className="st-lib-tab-focus" onClick={item.onSelect}
                role="tab" aria-disabled={item.disabled || undefined} aria-selected={Boolean(item.selected)} tabIndex={index === Math.max(0, active) ? 0 : -1}
                title={(item.tooltip ?? item.label ?? item.title) + shortcut + (item.preview ? " · Preview · Click to keep" : "")}
                aria-label={item.label ?? item.title} aria-current={item.selected ? "page" : undefined}
                aria-description={item.preview ? "Preview. Click to keep this tab open." : item.description}>
                {item.pinned && <Pin className="st-lib-pin" size={12} aria-label="Pinned" />}
                {item.mark}
                <span className="st-lib-cut st-lib-tab-name">{item.title}{item.detail}</span>
                {item.accessory && <span className="st-lib-tab-accessory">{item.accessory}</span>}
                {index < 9 && <kbd className="st-lib-tab-number" aria-hidden>{index + 1}</kbd>}
              </button>
              {item.selected && item.onClose && <kbd className="st-lib-close-hint" aria-hidden>{modifier}W</kbd>}
              {item.onClose && <Icon icon={X} label={close} title={close + (item.selected ? ` · ${modifier}W` : "")} action={item.onClose} />}
            </div>
          </ContextMenu>
        );
      })}
      {trailing}
    </nav>
  );
}
