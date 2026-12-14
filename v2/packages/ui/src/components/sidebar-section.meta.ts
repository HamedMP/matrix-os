import type { ComponentMeta } from "../meta";

export const sidebarSectionMeta = {
  component: "SidebarSection",
  whenNotToUse: [{ when: "A heading that opens a page", why: "The label toggles its rows.", instead: "SidebarRow" }],
  limits: { maxLabelChars: 24 },
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<SidebarSection label="Spaces" count={spaces.length} hint="⌥S" expanded={open} onToggle={toggle} actions={actions}>{rows}</SidebarSection>',
} satisfies ComponentMeta;
