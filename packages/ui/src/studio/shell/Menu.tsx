import { cloneElement, isValidElement, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import * as ContextMenuPrimitive from "@radix-ui/react-context-menu";
import * as DropdownPrimitive from "@radix-ui/react-dropdown-menu";
import { ChevronRight, type LucideIcon, Check } from "lucide-react";
import { formatShortcut } from "../primitives/primitive-model.js";
import { matchesShortcut } from "../model/shortcuts.js";

export interface MenuEntry {
  id: string;
  label: string;
  testId?: string;
  /** A quiet second line under the label (Figma 97.2 "Then by: Status" lists its shelves); it describes the item. */
  subtitle?: string;
  icon?: LucideIcon;
  shortcut?: string;
  /**
   * Context menus: keys that choose this top-level item while the menu is open (row menu Delete: ⌫). They are
   * menu-local, so they never reach the page behind it. Enter needs none: it chooses the focused item.
   */
  keys?: readonly string[];
  destructive?: boolean;
  /**
   * In a radio section or a submenu: one choice of a mutually exclusive group. In a plain section: an on/off checkbox
   * item ("Then by: Status"); `onSelect` toggles it.
   */
  checked?: boolean;
  disabled?: boolean;
  onSelect: () => void;
  /** A submenu (L10.1 "Move to project ›"): → opens it, ← closes it; `onSelect` is not used. */
  children?: readonly MenuEntry[];
  /**
   * In a dropdown: choosing the item swaps the open menu's content for this panel at the same spot (New… › New terminal
   * opens Figma 25.1's chooser, t1jb); `onSelect` is not used there. Context menus run `onSelect`.
   */
  panel?: () => ReactNode;
}

export interface MenuSection {
  id: string;
  label?: string;
  items: readonly MenuEntry[];
  /** One choice of the section is current (Group by): its items render as a radio group, named by their text. */
  radio?: boolean;
}

/** The Radix parts one menu kind renders with; context and dropdown menus share the markup. */
interface MenuKit {
  Item: typeof ContextMenuPrimitive.Item | typeof DropdownPrimitive.Item;
  CheckboxItem: typeof ContextMenuPrimitive.CheckboxItem | typeof DropdownPrimitive.CheckboxItem;
  RadioItem: typeof ContextMenuPrimitive.RadioItem | typeof DropdownPrimitive.RadioItem;
  RadioGroup: typeof ContextMenuPrimitive.RadioGroup | typeof DropdownPrimitive.RadioGroup;
  Separator: typeof ContextMenuPrimitive.Separator | typeof DropdownPrimitive.Separator;
  Label: typeof ContextMenuPrimitive.Label | typeof DropdownPrimitive.Label;
  Sub: typeof ContextMenuPrimitive.Sub | typeof DropdownPrimitive.Sub;
  SubTrigger: typeof ContextMenuPrimitive.SubTrigger | typeof DropdownPrimitive.SubTrigger;
  SubContent: typeof ContextMenuPrimitive.SubContent | typeof DropdownPrimitive.SubContent;
  Portal: typeof ContextMenuPrimitive.Portal | typeof DropdownPrimitive.Portal;
}

const CONTEXT_KIT: MenuKit = {
  RadioGroup: ContextMenuPrimitive.RadioGroup, RadioItem: ContextMenuPrimitive.RadioItem, CheckboxItem: ContextMenuPrimitive.CheckboxItem,
  Item: ContextMenuPrimitive.Item, Separator: ContextMenuPrimitive.Separator, Label: ContextMenuPrimitive.Label,
  Sub: ContextMenuPrimitive.Sub, SubTrigger: ContextMenuPrimitive.SubTrigger, SubContent: ContextMenuPrimitive.SubContent, Portal: ContextMenuPrimitive.Portal,
};
const DROPDOWN_KIT: MenuKit = {
  RadioGroup: DropdownPrimitive.RadioGroup, RadioItem: DropdownPrimitive.RadioItem, CheckboxItem: DropdownPrimitive.CheckboxItem,
  Item: DropdownPrimitive.Item, Separator: DropdownPrimitive.Separator, Label: DropdownPrimitive.Label,
  Sub: DropdownPrimitive.Sub, SubTrigger: DropdownPrimitive.SubTrigger, SubContent: DropdownPrimitive.SubContent, Portal: DropdownPrimitive.Portal,
};

function EntryBody({ item, subtitleId }: { item: MenuEntry; subtitleId?: string }) {
  return (
    <>
      {item.icon ? <item.icon aria-hidden strokeWidth={1.75} /> : null}
      {item.subtitle ? (
        <span className="st-menu-item-text">
          <span className="st-menu-item-label">{item.label}</span>
          {/* Out of the item's name; the item points at it with aria-describedby. */}
          <span id={subtitleId} className="st-menu-item-subtitle" aria-hidden>{item.subtitle}</span>
        </span>
      ) : <span className="st-menu-item-label">{item.label}</span>}
      {item.shortcut ? <span className="st-menu-item-shortcut">{formatShortcut(item.shortcut)}</span> : null}
    </>
  );
}

/** One choice of a radio section; a subtitle describes it (aria-describedby) without joining its name. */
function RadioEntry({ item, kit }: { item: MenuEntry; kit: MenuKit }) {
  const id = useId();
  const subtitleId = item.subtitle ? `${id}-subtitle` : undefined;
  return (
    <kit.RadioItem value={item.id} className="st-menu-item" disabled={item.disabled} aria-describedby={subtitleId} data-subtitle={item.subtitle ? "" : undefined}>
      <EntryBody item={item} subtitleId={subtitleId} />
      {item.checked ? <Check aria-hidden strokeWidth={1.75} className="st-menu-item-check" /> : null}
    </kit.RadioItem>
  );
}

function MenuEntryItem({ item, kit, container, onPanel }: { item: MenuEntry; kit: MenuKit; container?: HTMLElement | null; onPanel?: (panel: ReactNode) => void }) {
  const { Item, Sub, SubTrigger, SubContent, Portal } = kit;
  const destructive = item.destructive ? "true" : undefined;
  if (!item.children && item.checked !== undefined) {
    return (
      <kit.CheckboxItem className="st-menu-item" disabled={item.disabled} checked={item.checked} onCheckedChange={() => item.onSelect()}>
        <EntryBody item={item} />
        {item.checked ? <Check aria-hidden strokeWidth={1.75} className="st-menu-item-check" /> : null}
      </kit.CheckboxItem>
    );
  }
  if (!item.children) {
    return (
      <Item className="st-menu-item" data-destructive={destructive} disabled={item.disabled}
        data-testid={item.testId}
        data-menu-entry={item.keys ? item.id : undefined} aria-keyshortcuts={item.keys?.join(" ")} onSelect={(event: Event) => {
        if (item.panel && onPanel) {
          event.preventDefault();
          onPanel(item.panel());
        } else item.onSelect();
      }}>
        <EntryBody item={item} />
      </Item>
    );
  }
  const choices = item.children.filter(child => child.checked !== undefined);
  const { RadioGroup, RadioItem } = kit;
  return (
    <Sub>
      <SubTrigger className="st-menu-item" data-submenu={item.id} data-destructive={destructive} disabled={item.disabled}>
        <EntryBody item={item} />
        <ChevronRight aria-hidden strokeWidth={1.75} className="st-menu-item-chevron" />
      </SubTrigger>
      <Portal container={container ?? undefined}>
        <SubContent className="st-root st-menu" data-submenu={item.id} sideOffset={2} collisionPadding={8}>
          {choices.length > 0 && (
            <RadioGroup className="st-menu-radio-group" aria-label={item.label} value={choices.find(choice => choice.checked)?.id}
              onValueChange={id => choices.find(choice => choice.id === id)?.onSelect()}>
              {choices.map(choice => <RadioItem key={choice.id} value={choice.id} className="st-menu-item" disabled={choice.disabled}>
                <EntryBody item={choice} />
              </RadioItem>)}
            </RadioGroup>
          )}
          {item.children.filter(child => child.checked === undefined).map((child) => <MenuEntryItem key={child.id} item={child} kit={kit} container={container} />)}
        </SubContent>
      </Portal>
    </Sub>
  );
}

function MenuItems({ sections, kit, container, onPanel }: { sections: readonly MenuSection[]; kit: MenuKit; container?: HTMLElement | null; onPanel?: (panel: ReactNode) => void }) {
  const { Separator, Label } = kit;
  return (
    <>
      {sections.map((section, index) => (
        <div key={section.id} role="none">
          {index > 0 ? <Separator className="st-menu-separator" /> : null}
          {section.label ? <Label className="st-menu-label">{section.label}</Label> : null}
          {section.radio ? (
            <kit.RadioGroup className="st-menu-radio-group" aria-label={section.label} value={section.items.find((item) => item.checked)?.id}
              onValueChange={(id) => section.items.find((item) => item.id === id)?.onSelect()}>
              {section.items.map((item) => <RadioEntry key={item.id} item={item} kit={kit} />)}
            </kit.RadioGroup>
          ) : section.items.map((item) => <MenuEntryItem key={item.id} item={item} kit={kit} container={container} onPanel={onPanel} />)}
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
  /** Opened or closed (row menus start their `resolve` checks on open and abort them on close). */
  onOpenChange?: (open: boolean) => void;
}

/** Figma Menu `3032:269` as a right-click menu (also exported as `ContextMenu`). */
function isTextEntry(element: Element | null): boolean {
  return Boolean(element && (element.matches("input, textarea") || (element as HTMLElement).isContentEditable));
}

/**
 * An open context menu's own keys (`MenuEntry.keys`): the matching enabled top-level item is chosen as by a click, so
 * Radix runs it and closes the menu. A submenu's keys reach here through React's portal, but they act only at the top.
 */
function chooseItemByKey(event: KeyboardEvent<HTMLDivElement>, sections: readonly MenuSection[]) {
  if (event.defaultPrevented || event.nativeEvent.isComposing) return;
  if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
  const item = sections.flatMap((section) => section.items)
    .find((entry) => !entry.disabled && !entry.children && entry.keys?.some((key) => matchesShortcut(event, key)));
  if (!item) return;
  event.preventDefault();
  event.stopPropagation();
  [...event.currentTarget.querySelectorAll<HTMLElement>("[data-menu-entry]")].find((element) => element.dataset.menuEntry === item.id)?.click();
}

export function ContextMenu({ sections, children, label, onOpenChange }: ContextMenuProps) {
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
    <ContextMenuPrimitive.Root modal={false} {...(onOpenChange ? { onOpenChange } : {})}>
      <ContextMenuPrimitive.Trigger asChild>{child}</ContextMenuPrimitive.Trigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Content className="st-root st-menu" aria-label={label} collisionPadding={8}
          onKeyDown={(event) => chooseItemByKey(event, sections)}
          // An item that opened a text field (the sidebar's inline Rename) keeps focus there; closing must not steal it.
          onCloseAutoFocus={(event) => { if (isTextEntry(document.activeElement)) event.preventDefault(); }}>
          <MenuItems sections={sections} kit={CONTEXT_KIT} />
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
  // An item's panel replaces the items until the menu closes; the next open starts from the items again.
  const [panel, setPanel] = useState<ReactNode | null>(null);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (panel) content.current?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')?.focus();
  }, [panel]);
  return (
    <DropdownPrimitive.Root modal={false} open={open} onOpenChange={(next) => { if (!next) setPanel(null); onOpenChange?.(next); }}>
      <DropdownPrimitive.Trigger asChild>{trigger}</DropdownPrimitive.Trigger>
      <DropdownPrimitive.Portal container={container ?? undefined}>
        <DropdownPrimitive.Content ref={content} className="st-root st-menu" data-panel={panel ? "" : undefined} aria-label={label}
          align={align} sideOffset={4} collisionPadding={8}
          // An item that opened a text field (the sidebar's inline create row) keeps focus there; closing must not steal it.
          onCloseAutoFocus={(event) => { if (isTextEntry(document.activeElement)) event.preventDefault(); }}>
          {panel ?? <MenuItems sections={sections} kit={DROPDOWN_KIT} container={container} onPanel={setPanel} />}
        </DropdownPrimitive.Content>
      </DropdownPrimitive.Portal>
    </DropdownPrimitive.Root>
  );
}
