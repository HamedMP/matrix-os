import type { ComponentMeta } from "../meta";

export const breadcrumbMeta = {
  component: "Breadcrumb",
  whenNotToUse: [
    {
      when: "Switching between pages of one place",
      why: "Page tabs show sibling pages; a breadcrumb shows where something sits in a hierarchy.",
      instead: "<PageTabs>",
    },
    {
      when: "A single label with no parents",
      why: "One crumb is just a title.",
      instead: "a heading",
    },
  ],
  limits: { maxLabelChars: 80 },
  aliases: ["path bar", "crumbs"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<Breadcrumb label="Folder path" items={[{ key: "~", label: "Home", icon: <House />, onSelect: () => go("~") }, { key: "~/docs", label: "docs" }]} />',
} satisfies ComponentMeta;
