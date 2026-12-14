import type { ComponentMeta } from "../meta";

export const directoryListMeta = {
  component: "DirectoryList",
  aliases: ["DirectoryRow", "DirectoryNotice"],
  whenNotToUse: [
    {
      when: "A short list inside a card or a sidebar",
      why: "The directory is a full-width table of every project or Space with three count columns.",
      instead: "<ListRow> or <SidebarRow>",
    },
    {
      when: "Rows without counts to compare",
      why: "The count columns are what make a directory worth scanning; without them it is a plain list.",
      instead: "<ListRow>",
    },
  ],
  limits: { maxLabelChars: 60 },
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<DirectoryList label="Projects" columns={["Name", "Checked out on", "Sessions", "Working", "Needs you"]}><DirectoryRow icon={mark} label="site" detail="This computer · ~/site" counts={counts} render={<Link … />} /></DirectoryList>',
} satisfies ComponentMeta;
