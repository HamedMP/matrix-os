import type { ComponentMeta } from "../meta";

export const fileSidebarMeta = {
  component: "FileSidebar",
  whenNotToUse: [
    {
      when: "The Studio sidebar or a place's own sidebar",
      why: "The shell sidebar uses 29 px rows, number hints and collapsible sections.",
      instead: "<SidebarRow> and <SectionHeader>",
    },
  ],
  limits: { maxLabelChars: 40 },
  aliases: ["FileSidebarRow", "FileSidebarHeading", "Files sidebar", "Finder sidebar"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<FileSidebar label="Places"><FileSidebarHeading>Favorites</FileSidebarHeading><FileSidebarRow icon={<House />} label="Home" selected onClick={goHome} /></FileSidebar>',
} satisfies ComponentMeta;
