import type { ComponentMeta } from "../meta";

export const iconSegmentsMeta = {
  component: "IconSegments",
  whenNotToUse: [
    {
      when: "Options whose icons are not universally understood",
      why: "Icon-only segments rely on the tooltip; unfamiliar icons slow people down.",
      instead: "<SegmentedControl> with text labels",
    },
    {
      when: "Offering a view that is not built yet",
      why: "Every segment switches immediately; a segment that does nothing is a fake button.",
      instead: "leave it out of `segments`",
    },
  ],
  limits: { maxLabelChars: 24 },
  aliases: ["view toggle", "icon toggle group"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<IconSegments label="View" segments={[{ value: "list", label: "List", icon: <List /> }, { value: "icons", label: "Icons", icon: <LayoutGrid /> }]} value={view} onValueChange={setView} />',
} satisfies ComponentMeta;
