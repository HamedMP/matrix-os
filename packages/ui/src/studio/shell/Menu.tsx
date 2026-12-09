import { cloneElement, isValidElement, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import * as ContextMenuPrimitive from "@radix-ui/react-context-menu";
import * as DropdownPrimitive from "@radix-ui/react-dropdown-menu";
import type { LucideIcon } from "lucide-react";
import { formatShortcut } from "../primitives/primitive-model.js";

export interface MenuEntry {
  id: string;
  label: string;
  icon?: LucideIcon;
  shortcut?: string;
  destructive?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface MenuSection { id: string; label?: string; items: readonly MenuEntry[] }

type ItemComponent = typeof ContextMenuPrimitive.Item | typeof DropdownPrimitive.Item;

function MenuItems({ sections, Item, Separator, Label }: {
  sections: readonly MenuSection[];
  Item: ItemComponent;
  Separator: typeof ContextMenuPrimitive.Separator | typeof DropdownPrimitive.Separator;
  Label: typeof ContextMenuPrimitive.Label | typeof DropdownPrimitive.Label;
}) {
  return (
    <>
      {sections.map((section, index) => (
        <div key={section.id} role="none">
          {index > 0 ? <Separator className="st-menu-separator" /> : null}
          {section.label ? <Label className="st-menu-label">{section.label}</Label> : null}
          {section.items.map((item) => (
            <Item
              key={item.id}
              className="st-menu-item"
              data-destructive={item.destructive ? "true" : undefined}
              disabled={item.disabled}
              onSelect={() => item.onSelect()}
            >
              {item.icon ? <item.icon aria-hidden strokeWidth={1.75} /> : null}
              <span className="st-menu-item-label">{item.label}</span>
              {item.shortcut ? <span className="st-menu-item-shortcut">{formatShortcut(item.shortcut)}</span> : null}
            </Item>
          ))}
        </div>
      ))}
    </>
  );
}

/** Opens the same menu from the keyboard: ⇧F10 dispatches a contextmenu event at the row's centre. */
function openContextMenuFromKeyboard(event: KeyboardEvent<HTMLElement>) {
  if (!(event.shiftKey && event.key === "F10") && event.key !== "ContextMenu") return;
  event.preventDefault();
  // A display:contents wrapper has no box: anchor at the focused row (the event target) instead.
  const rect = (event.target as HTMLElement).getBoundingClientRect();
  event.currentTarget.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }));
}

export interface ContextMenuProps {
  sections: readonly MenuSection[];
  /** One focusable element: the row. Right-click and ⇧F10 open the menu. */
  children: ReactElement<{ onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void }>;
  label?: string;
}

/** Figma Menu `3032:269` as a right-click menu (also exported as `ContextMenu`). */
export function ContextMenu({ sections, children, label }: ContextMenuProps) {
  if (sections.length === 0) return children;
  const child = isValidElement(children)
    ? cloneElement(children, {
        onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
          children.props.onKeyDown?.(event);
          if (!event.defaultPrevented) openContextMenuFromKeyboard(event);
        },
      })
    : children;
  return (
    <ContextMenuPrimitive.Root modal={false}>
      <ContextMenuPrimitive.Trigger asChild>{child}</ContextMenuPrimitive.Trigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Content className="st-root st-menu" aria-label={label} collisionPadding={8}>
          <MenuItems sections={sections} Item={ContextMenuPrimitive.Item} Separator={ContextMenuPrimitive.Separator} Label={ContextMenuPrimitive.Label} />
        </ContextMenuPrimitive.Content>
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Root>
  );
}

export interface DropdownMenuProps {
  sections: readonly MenuSection[];
  /** The ⋯ or + button. */
  trigger: ReactNode;
  label?: string;
  align?: "start" | "end";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Portal target. Inside a modal `<dialog>` pass an element in it: the rest of the page is inert there. */
  container?: HTMLElement | null;
}

/** Figma Menu `3032:269` opened from a button (row ⋯, sidebar +). */
export function Menu({ sections, trigger, label, align = "start", open, onOpenChange, container }: DropdownMenuProps) {
  return (
    <DropdownPrimitive.Root modal={false} open={open} onOpenChange={onOpenChange}>
      <DropdownPrimitive.Trigger asChild>{trigger}</DropdownPrimitive.Trigger>
      <DropdownPrimitive.Portal container={container ?? undefined}>
        <DropdownPrimitive.Content className="st-root st-menu" aria-label={label} align={align} sideOffset={4} collisionPadding={8}>
          <MenuItems sections={sections} Item={DropdownPrimitive.Item} Separator={DropdownPrimitive.Separator} Label={DropdownPrimitive.Label} />
        </DropdownPrimitive.Content>
      </DropdownPrimitive.Portal>
    </DropdownPrimitive.Root>
  );
}
