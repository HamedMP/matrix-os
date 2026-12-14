import type { ComponentMeta } from "../meta";

export const tooltipMeta = {
  component: "Tooltip",
  whenNotToUse: [
    {
      when: "Information a person needs to finish the task",
      why: "Tooltips need hover and never show on touch; required information hidden there is lost.",
      instead: "visible helper text in text-muted-foreground",
    },
  ],
  limits: { maxLabelChars: 60 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<Tooltip label="New terminal ⌘T"><Button>…</Button></Tooltip>',
} satisfies ComponentMeta;
