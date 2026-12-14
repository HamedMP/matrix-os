import type { ComponentMeta } from "../meta";

export const alertDialogMeta = {
  component: "AlertDialog",
  whenNotToUse: [
    {
      when: "A change that is easy to take back, like renaming or removing a link",
      why: "Confirming harmless actions trains people to click through the dialog without reading it.",
      instead: "do it at once and offer undo",
    },
    {
      when: "A form or anything with more than one decision",
      why: "An alert dialog asks one yes-or-no question about one item.",
      instead: "<Dialog> or <SheetPopover>",
    },
  ],
  limits: { maxLabelChars: 24 },
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<AlertDialog open={open} onOpenChange={setOpen} title={`Delete ${space.name}?`} description="Its tabs stay open; its projects are not deleted." confirmLabel="Delete Space" onConfirm={remove} />',
} satisfies ComponentMeta;
