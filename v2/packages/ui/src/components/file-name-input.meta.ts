import type { ComponentMeta } from "../meta";

export const fileNameInputMeta = {
  component: "FileNameInput",
  whenNotToUse: [
    {
      when: "Naming something in a form or dialog",
      why: "This field lives inside a file row, commits on blur and has no label or error line.",
      instead: "<TextField>",
    },
    {
      when: "Renaming a project, Space or chat title",
      why: "Those titles are edited in place with their own heading style.",
      instead: "<InlineTitle>",
    },
  ],
  limits: { maxLabelChars: 255 },
  aliases: ["inline rename", "rename field", "Finder rename"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<FileRow … editor={<FileNameInput label="Rename notes.md" initial="notes.md" onCommit={rename} onCancel={stop} />} /> — selects the name without its extension; Enter or blur commits, Escape cancels.',
} satisfies ComponentMeta;
