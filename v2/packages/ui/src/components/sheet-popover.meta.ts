import type { ComponentMeta } from "../meta";

export const sheetPopoverMeta = {
  component: "SheetPopover",
  aliases: ["SheetFooter"],
  whenNotToUse: [
    {
      when: "Read-only content or a quick choice from a trigger",
      why: "A sheet is a small form with a title, a close button and a footer with Cancel and a primary action.",
      instead: "<Popover> or <ActionMenu>",
    },
    {
      when: "A yes-or-no question about a destructive action",
      why: "Destructive actions need a modal alert that names the consequence.",
      instead: "<AlertDialog>",
    },
    {
      when: "A long form with many sections",
      why: "A sheet floats over the workspace at 320 px wide; long forms need room.",
      instead: "a page or <Dialog>",
    },
  ],
  limits: { maxLabelChars: 32 },
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<SheetPopover open={open} onOpenChange={setOpen} anchor={button} title="Edit Space"><form>…<SheetFooter>…</SheetFooter></form></SheetPopover>',
} satisfies ComponentMeta;
