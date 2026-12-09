"use client";

import * as ContextMenu from "@radix-ui/react-context-menu";
import { Check, ChevronRight } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";
import type { DesktopMenuItem } from "./desktop-menu-model";
import { formatShortcut } from "../studio/primitives/primitive-model";

// swarm-stub: Menu/ContextMenu primitive from WS-3 (packages/ui/src/studio). Until it lands this
// renders the shared model on Radix directly, which is what WS-3's primitive wraps.

const itemClass = "relative flex h-7 cursor-default select-none items-center gap-2 rounded-md px-2 text-[13px] outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-[var(--bg-hover,var(--accent))]";
const surfaceStyle = {
  background: "var(--bg-overlay, var(--bg-surface, var(--popover)))",
  color: "var(--text-primary, var(--popover-foreground))",
  borderColor: "var(--border-default, var(--border-subtle, var(--border)))",
};

function MenuItems({ items, zIndex }: { items: DesktopMenuItem[]; zIndex: number }) {
  return items.map((item) => {
    switch (item.kind) {
      case "separator":
        return <ContextMenu.Separator key={item.id} className="my-1 h-px" style={{ background: surfaceStyle.borderColor }} />;
      case "action":
        return (
          <ContextMenu.Item
            key={item.id}
            data-menu-item={item.id}
            disabled={item.disabled}
            onSelect={item.onSelect}
            className={itemClass}
            style={item.danger ? { color: "var(--danger-text, var(--destructive, #c2410c))" } : undefined}
          >
            <span className="flex-1 truncate">{item.label}</span>
            {item.shortcut ? <span className="ml-6 text-[12px] opacity-60" aria-hidden="true">{formatShortcut(item.shortcut)}</span> : null}
          </ContextMenu.Item>
        );
      case "radio":
        return (
          <ContextMenu.CheckboxItem
            key={item.id}
            data-menu-item={item.id}
            checked={item.checked}
            onSelect={item.onSelect}
            className={`${itemClass} pl-7`}
          >
            <ContextMenu.ItemIndicator className="absolute left-2 inline-flex items-center">
              <Check size={13} aria-hidden="true" />
            </ContextMenu.ItemIndicator>
            {item.label}
          </ContextMenu.CheckboxItem>
        );
      case "submenu":
        return (
          <ContextMenu.Sub key={item.id}>
            <ContextMenu.SubTrigger data-menu-item={item.id} className={itemClass}>
              <span className="flex-1">{item.label}</span>
              <ChevronRight size={13} aria-hidden="true" />
            </ContextMenu.SubTrigger>
            <ContextMenu.Portal>
              <ContextMenu.SubContent className="min-w-[180px] rounded-lg border p-1 shadow-lg" style={{ ...surfaceStyle, zIndex }}>
                <MenuItems items={item.items} zIndex={zIndex} />
              </ContextMenu.SubContent>
            </ContextMenu.Portal>
          </ContextMenu.Sub>
        );
      default: {
        const exhaustive: never = item;
        return exhaustive;
      }
    }
  });
}

/** ⇧F10 and the context-menu key open the menu at the focused element (D-23). */
export function openContextMenuFromKeyboard(event: ReactKeyboardEvent<HTMLElement>): boolean {
  const isMenuKey = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
  if (!isMenuKey) return false;
  event.preventDefault();
  const rect = event.currentTarget.getBoundingClientRect();
  event.currentTarget.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
  }));
  return true;
}

export function DesktopContextMenu({
  items,
  children,
  zIndex = 1000,
  label,
  onOpenChange,
}: {
  items: DesktopMenuItem[];
  /** The trigger; it receives the context-menu handlers (Radix `asChild`). */
  children: ReactElement;
  zIndex?: number;
  label?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  if (items.length === 0) return children;
  return (
    <ContextMenu.Root modal={false} onOpenChange={onOpenChange}>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          aria-label={label}
          data-desktop-context-menu
          data-launchpad-interactive
          className="min-w-[220px] rounded-lg border p-1 shadow-lg"
          style={{ ...surfaceStyle, zIndex }}
          loop
        >
          <MenuItems items={items} zIndex={zIndex} />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
