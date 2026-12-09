"use client";

import * as ContextMenu from "@radix-ui/react-context-menu";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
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

// Context and dropdown menus are both thin wrappers over @radix-ui/react-menu with the same
// part props, so one renderer serves both; each menu passes its own parts for its own context.
type MenuParts = Pick<typeof ContextMenu, "Item" | "Separator" | "CheckboxItem" | "ItemIndicator" | "Sub" | "SubTrigger" | "SubContent" | "Portal">;
const DROPDOWN_PARTS = DropdownMenu as unknown as MenuParts;

function MenuItems({ items, zIndex, parts = ContextMenu }: { items: DesktopMenuItem[]; zIndex: number; parts?: MenuParts }) {
  const Menu = parts;
  return items.map((item) => {
    switch (item.kind) {
      case "separator":
        return <Menu.Separator key={item.id} className="my-1 h-px" style={{ background: surfaceStyle.borderColor }} />;
      case "action":
        return (
          <Menu.Item
            key={item.id}
            data-menu-item={item.id}
            disabled={item.disabled}
            onSelect={item.onSelect}
            className={itemClass}
            style={item.danger ? { color: "var(--danger-text, var(--destructive, #c2410c))" } : undefined}
          >
            <span className="flex-1 truncate">{item.label}</span>
            {item.shortcut ? <span className="ml-6 text-[12px] opacity-60" aria-hidden="true">{formatShortcut(item.shortcut)}</span> : null}
          </Menu.Item>
        );
      case "radio":
        return (
          <Menu.CheckboxItem
            key={item.id}
            data-menu-item={item.id}
            checked={item.checked}
            onSelect={item.onSelect}
            className={`${itemClass} pl-7`}
          >
            <Menu.ItemIndicator className="absolute left-2 inline-flex items-center">
              <Check size={13} aria-hidden="true" />
            </Menu.ItemIndicator>
            {item.label}
          </Menu.CheckboxItem>
        );
      case "submenu":
        return (
          <Menu.Sub key={item.id}>
            <Menu.SubTrigger data-menu-item={item.id} className={itemClass}>
              <span className="flex-1">{item.label}</span>
              <ChevronRight size={13} aria-hidden="true" />
            </Menu.SubTrigger>
            <Menu.Portal>
              <Menu.SubContent className="min-w-[180px] rounded-lg border p-1 shadow-lg" style={{ ...surfaceStyle, zIndex }}>
                <MenuItems items={item.items} zIndex={zIndex} parts={parts} />
              </Menu.SubContent>
            </Menu.Portal>
          </Menu.Sub>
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

/** The same menu model behind a button (a `…` menu), so it matches the right-click menu. */
export function DesktopDropdownMenu({
  items,
  children,
  zIndex = 1000,
  label,
}: {
  items: DesktopMenuItem[];
  /** The trigger button (Radix `asChild`). */
  children: ReactElement;
  zIndex?: number;
  label: string;
}) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild disabled={items.length === 0}>{children}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          aria-label={label}
          data-desktop-context-menu
          data-launchpad-interactive
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="min-w-[220px] rounded-lg border p-1 shadow-lg"
          style={{ ...surfaceStyle, zIndex }}
          loop
        >
          <MenuItems items={items} zIndex={zIndex} parts={DROPDOWN_PARTS} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
