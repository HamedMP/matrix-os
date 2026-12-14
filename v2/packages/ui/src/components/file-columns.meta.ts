import type { ComponentMeta } from "../meta";

export const fileColumnsMeta = {
  component: "FileColumns",
  whenNotToUse: [
    {
      when: "A flat folder where people sort by size or date",
      why: "Columns show the path, not metadata.",
      instead: "<FileList>",
    },
    {
      when: "Settings or any navigation that is not a folder tree",
      why: "Each column is one folder; other hierarchies read as files.",
      instead: "the place's own sidebar sections",
    },
  ],
  limits: { maxLabelChars: 255 },
  aliases: ["FileColumn", "FileColumnRow", "column view", "Finder column view"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<FileColumns label="Folders"><FileColumn label="docs" tabIndex={0}><FileColumnRow id={id} icon={<Folder />} name="guides" folder selected onSelect={select} onOpen={open} /></FileColumn></FileColumns>',
} satisfies ComponentMeta;
