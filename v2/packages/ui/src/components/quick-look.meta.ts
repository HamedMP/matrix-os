import type { ComponentMeta } from "../meta";

export const quickLookMeta = {
  component: "QuickLook",
  whenNotToUse: [
    {
      when: "Asking a question or collecting input",
      why: "Quick Look only shows a file; it has no form area or primary action.",
      instead: "<Dialog>",
    },
    {
      when: "Editing a file",
      why: "Quick Look closes on Space; edits belong in a file tab.",
      instead: "open the file in its own tab",
    },
  ],
  limits: { maxLabelChars: 255 },
  aliases: ["file preview overlay"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<QuickLook open={open} onOpenChange={setOpen} title="roadmap.pdf" hint="Space to close" actions={<Button>Open</Button>}><Viewer /></QuickLook>',
} satisfies ComponentMeta;
