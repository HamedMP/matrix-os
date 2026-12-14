import type { ComponentMeta } from "../meta";

export const pageTabsMeta = {
  component: "PageTabs",
  whenNotToUse: [
    {
      when: "Opening a computer, project, chat or terminal",
      why: "Those are places: they get a PlaceTab that persists across restarts.",
      instead: "<PlaceTab>",
    },
  ],
  limits: { maxLabelChars: 16 },
  allowedClasses: [],
  allowedStyles: [],
  example: "<PageTabs tabs={pages} value={page} onValueChange={setPage} />",
} satisfies ComponentMeta;
