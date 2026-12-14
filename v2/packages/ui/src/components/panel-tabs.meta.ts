import type { ComponentMeta } from "../meta";

export const panelTabsMeta = {
  component: "PanelTabs",
  whenNotToUse: [
    {
      when: "Switching places across the top of the window",
      why: "Panel tabs live inside one chat's side panel and close without asking.",
      instead: "<PlaceTab>",
    },
    {
      when: "Switching sections of one page",
      why: "Sections are not closable and have no add menu.",
      instead: "<PageTabs>",
    },
  ],
  aliases: ["side panel tabs", "right panel tabs"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<PanelTabs label="Side panel" tabs={tabs} activeId={active} onSelect={select} onClose={close} addItems={[{ id: "terminal", icon: <SquareTerminal />, label: "Terminal", shortcut: "T" }, { id: "browser", icon: <Globe />, label: "Browser", shortcut: "B", disabled: "Not built yet", badge: "Soon" }]} onAdd={add} actions={<IconButton … />} /> — a letter key picks an add item while its menu is open.',
} satisfies ComponentMeta;
