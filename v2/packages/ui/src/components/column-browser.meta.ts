import type { ComponentMeta } from "../meta";

export const columnBrowserMeta = {
  component: "ColumnBrowser",
  whenNotToUse: [
    { when: "Choosing a file or managing files", why: "The columns show folders only.", instead: "Files" },
    { when: "Entering free text", why: "The field suggests existing folders.", instead: "<TextField>" },
  ],
  limits: { maxLabelChars: 32 },
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ColumnBrowser label="Location" value={path} onValueChange={setPath} onChoose={setPath} source={folders} />',
} satisfies ComponentMeta;
