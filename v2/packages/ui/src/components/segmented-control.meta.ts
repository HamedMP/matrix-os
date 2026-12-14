import type { ComponentMeta } from "../meta";

export const segmentedControlMeta = {
  component: "SegmentedControl",
  whenNotToUse: [
    {
      when: "More than four options, or options that need a picture",
      why: "Segments share one row; long lists get cramped and pictures do not fit.",
      instead: "<Select> for long lists, <ChoiceCards> for pictured options",
    },
    {
      when: "Switching between pages of a screen",
      why: "Page tabs show where you are inside a place.",
      instead: "<PageTabs>",
    },
  ],
  limits: { maxLabelChars: 20 },
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<SegmentedControl label="Folder" segments={[{ value: "new", label: "New folder" }, { value: "existing", label: "Existing folder" }]} value={mode} onValueChange={setMode} />',
} satisfies ComponentMeta;
