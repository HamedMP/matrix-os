import type { ComponentMeta } from "../meta";

export const cardMeta = {
  component: "Card",
  whenNotToUse: [
    {
      when: "A single number with a label",
      why: "Stat keeps numbers aligned and tabular across the stats row.",
      instead: "<Stat label=… value=… />",
    },
  ],
  limits: { maxLabelChars: 32 },
  aliases: ["panel", "section", "box"],
  allowedClasses: ["col-span-*", "row-span-*", "min-h-*", "h-*", "self-*", "flex-1"],
  allowedStyles: [],
  example: '<Card title="Live now" action={<CardLink>View all</CardLink>}>…</Card>',
} satisfies ComponentMeta;
