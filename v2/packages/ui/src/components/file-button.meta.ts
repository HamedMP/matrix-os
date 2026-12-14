import type { ComponentMeta } from "../meta";

export const fileButtonMeta = {
  component: "FileButton",
  whenNotToUse: [
    {
      when: "Choosing a folder or a path on another computer",
      why: "The browser file picker reads one local file into the page; it cannot browse a Matrix computer.",
      instead: "the Files app or a path <TextField>",
    },
    {
      when: "Typing or pasting text",
      why: "A file button only opens the system picker.",
      instead: "<TextField>",
    },
  ],
  limits: { maxLabelChars: 24 },
  aliases: ["import button", "file picker", "upload button"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<FileButton accept="application/json,.json" icon={<Download />} onFile={importFile}>Import theme</FileButton>',
} satisfies ComponentMeta;
