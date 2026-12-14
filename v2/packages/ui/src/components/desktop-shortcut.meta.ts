import type { ComponentMeta } from "../meta";

export const desktopShortcutMeta = {
  component: "DesktopShortcut",
  whenNotToUse: [
    {
      when: "An app is in the launcher or dock",
      why: "Launcher and dock items open on one click. Desktop shortcuts select first.",
      instead: "<DesktopIcon> or <DockItem>",
    },
  ],
  limits: { maxLabelChars: 80 },
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<DesktopShortcut icon={<AppIcon name="notes" />} label="Notes" size="medium" selected={selected} onDoubleClick={open} />',
} satisfies ComponentMeta;
