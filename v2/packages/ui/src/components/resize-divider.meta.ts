import type { ComponentMeta } from "../meta";

export const resizeDividerMeta = {
  component: "ResizeDivider",
  whenNotToUse: [
    {
      when: "Changing the width of a pane",
      why: "This adjusts the height of the preceding flex sibling. Both siblings need a minimum height.",
      instead: "ResizeHandle",
    },
  ],
  limits: { maxLabelChars: 40 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<ResizeDivider label="Resize places" onCommit={setHeight} />',
} satisfies ComponentMeta;
