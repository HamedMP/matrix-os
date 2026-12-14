import type { ComponentMeta } from "../meta";

export const dialogMeta = {
  component: "Dialog",
  whenNotToUse: [
    {
      when: "Showing a menu or a few options anchored to a button",
      why: "A dialog takes over the window and centres itself; anchored choices should open from their trigger.",
      instead: "a menu or popover (added with the menus set)",
    },
    {
      when: "A place the person will return to (settings, a project, a computer)",
      why: "Places persist as tabs and survive restarts; a dialog is gone once closed.",
      instead: "a route with a <PlaceTab>",
    },
  ],
  limits: { maxLabelChars: 40 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<Dialog open={open} onOpenChange={setOpen} title="Keyboard shortcuts">…</Dialog>',
} satisfies ComponentMeta;
