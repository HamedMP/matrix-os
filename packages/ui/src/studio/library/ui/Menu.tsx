"use client";

import * as Context from "@radix-ui/react-context-menu";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Check, ChevronRight } from "lucide-react";
import { cloneElement, type KeyboardEvent, type ReactElement } from "react";
import type { MenuEntry, MenuSection } from "../../shell/Menu";
import { matchesShortcut } from "../../model/shortcuts";
import { formatShortcut } from "../../primitives/primitive-model";
import "./motion.css";
import "./ui.css";

type MenuKit = typeof Context | typeof Dropdown;

function Label({ item }: { item: MenuEntry }) {
  return <>{item.icon && <item.icon size={15} aria-hidden />}<span className="st-lib-menu-item-label">{item.label}</span>
    {item.shortcut && <kbd>{formatShortcut(item.shortcut)}</kbd>}
    {item.checked && <Check size={14} aria-hidden />}
  </>;
}

function Entries({ sections, kit }: { sections: readonly MenuSection[]; kit: MenuKit }) {
  const { Group, Item, Separator, Label: GroupLabel, Sub, SubTrigger, SubContent, Portal } = kit;
  return sections.map((section, index) => <Group key={section.id}>
    {index > 0 && <Separator className="st-lib-menu-separator" />}
    {section.label && <GroupLabel className="st-lib-menu-label">{section.label}</GroupLabel>}
    {section.items.map(item => item.children?.length
      ? <Sub key={item.id}>
        <SubTrigger className="st-lib-menu-row" disabled={item.disabled}><Label item={item} /><ChevronRight size={14} aria-hidden /></SubTrigger>
        <Portal><SubContent className="st-lib-menu" collisionPadding={8}>
          <Entries sections={[{ id: item.id, items: item.children }]} kit={kit} />
        </SubContent></Portal>
      </Sub>
      : <Item key={item.id} className="st-lib-menu-row" disabled={item.disabled} data-destructive={item.destructive || undefined}
        data-testid={item.testId} data-menu-entry={item.keys ? item.id : undefined} aria-keyshortcuts={item.keys?.join(" ")}
        onSelect={item.onSelect}><Label item={item} /></Item>)}
  </Group>);
}

function contextFromKey(event: KeyboardEvent<HTMLElement>) {
  if (!(event.shiftKey && event.key === "F10") && event.key !== "ContextMenu") return;
  event.preventDefault();
  const { left, top, width, height } = (event.target as HTMLElement).getBoundingClientRect();
  event.currentTarget.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, clientX: left + width / 2, clientY: top + height / 2,
  }));
}

function chooseItemByKey(event: KeyboardEvent<HTMLDivElement>, sections: readonly MenuSection[]) {
  if (event.defaultPrevented || event.nativeEvent.isComposing || !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target)) return;
  const item = sections.flatMap(section => section.items)
    .find(entry => !entry.disabled && !entry.children && entry.keys?.some(key => matchesShortcut(event, key)));
  if (!item) return;
  event.preventDefault();
  event.stopPropagation();
  Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-menu-entry]"))
    .find(element => element.dataset.menuEntry === item.id)?.click();
}

export function ContextMenu({ sections, label, children, onOpenChange, privateLabel }: {
  sections: readonly MenuSection[]; label: string;
  children: ReactElement<{ onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void }>;
  onOpenChange?: (open: boolean) => void;
  privateLabel?: boolean;
}) {
  const trigger = cloneElement(children, { onKeyDown(event) {
    children.props.onKeyDown?.(event);
    if (!event.defaultPrevented) contextFromKey(event);
  } });
  return <Context.Root modal={false} onOpenChange={onOpenChange}>
    <Context.Trigger asChild>{trigger}</Context.Trigger>
    <Context.Portal><Context.Content className={privateLabel ? "st-lib-menu ph-no-capture" : "st-lib-menu"}
      data-context-menu aria-label={label} collisionPadding={8}
      onKeyDown={event => chooseItemByKey(event, sections)}
      onCloseAutoFocus={event => {
        const el = document.activeElement;
        if (el instanceof HTMLElement && (el.matches("input,textarea") || el.isContentEditable)) event.preventDefault();
      }}>
      <Entries sections={sections} kit={Context} />
    </Context.Content></Context.Portal>
  </Context.Root>;
}

export function Menu({ sections, label, trigger }: { sections: readonly MenuSection[]; label: string; trigger: ReactElement }) {
  return <Dropdown.Root modal={false}>
    <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
    <Dropdown.Portal><Dropdown.Content className="st-lib-menu" aria-label={label} align="start" sideOffset={6} collisionPadding={8}>
      <Entries sections={sections} kit={Dropdown} />
    </Dropdown.Content></Dropdown.Portal>
  </Dropdown.Root>;
}
