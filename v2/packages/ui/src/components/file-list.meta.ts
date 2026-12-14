import type { ComponentMeta } from "../meta";

export const fileListMeta = {
  component: "FileList",
  whenNotToUse: [
    {
      when: "A list of projects, Spaces or sessions",
      why: "File rows carry kind, size and modified columns that only make sense for files.",
      instead: "<ListRow>",
    },
    {
      when: "Navigation in a chrome sidebar",
      why: "Sidebars use chrome colours and their own row height.",
      instead: "<FileSidebarRow> or <SidebarRow>",
    },
  ],
  limits: { maxLabelChars: 255 },
  aliases: ["FileRow", "file table", "Finder list view"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<FileList label="Files in docs" tabIndex={0} sort={sort} onSort={changeSort} onKeyDown={onKey}><FileRow id={id} icon={<Folder />} name="docs" kind="Folder" size="—" modified="Dec 7 17:40" selected={false} onSelect={select} onOpen={open} /></FileList>',
} satisfies ComponentMeta;
