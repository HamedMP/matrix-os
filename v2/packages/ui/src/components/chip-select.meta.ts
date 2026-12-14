import type { ComponentMeta } from "../meta";

export const chipSelectMeta = {
  component: "ChipSelect",
  aliases: ["ContextChip"],
  whenNotToUse: [
    {
      when: "A labelled setting in a form or Settings page",
      why: "Chips hide their label and read as context, not as a form field.",
      instead: "<Select>",
    },
    {
      when: "Running a command",
      why: "A chip keeps a value; commands belong in a menu or a button.",
      instead: "<ActionMenu>",
    },
  ],
  limits: { maxLabelChars: 32 },
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ChipSelect label="Project" options={projects} value={projectId} onValueChange={setProject} /> · <ContextChip icon={<Folder />} label="matrix-os" title="Open project" onClick={open} />',
} satisfies ComponentMeta;
