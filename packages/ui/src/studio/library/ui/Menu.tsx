"use client";

import * as Context from "@radix-ui/react-context-menu";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Check, ChevronRight } from "lucide-react";
import type { ReactElement } from "react";
import type { MenuEntry, MenuSection } from "../../shell/Menu";
import "./motion.css";
import "./ui.css";

type MenuKit = typeof Context | typeof Dropdown;

function Label({ item }: { item: MenuEntry }) {
  return <>{item.icon && <item.icon size={15} aria-hidden />}{item.label}
    {item.shortcut && <kbd>{item.shortcut}</kbd>}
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
        data-testid={item.testId} onSelect={item.onSelect}><Label item={item} /></Item>)}
  </Group>);
}

export function ContextMenu({ sections, label, children }: { sections: readonly MenuSection[]; label: string; children: ReactElement }) {
  return <Context.Root modal={false}>
    <Context.Trigger asChild>{children}</Context.Trigger>
    <Context.Portal><Context.Content className="st-lib-menu" data-context-menu aria-label={label} collisionPadding={8}>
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
