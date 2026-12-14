import type { ComponentMeta } from "../meta";

export const switchMeta = {
  component: "Switch",
  whenNotToUse: [
    {
      when: "A choice inside a form that is saved with a button",
      why: "A switch applies the moment it flips; inside a form it suggests the change is already saved.",
      instead: "<Checkbox>",
    },
    {
      when: "Choosing between more than on and off",
      why: "A switch has two states; a third (such as System) needs its own option.",
      instead: "<SegmentedControl>",
    },
  ],
  aliases: ["toggle", "setting toggle"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<Switch label="Show status bar" checked={statusBar} onCheckedChange={setStatusBar} />',
} satisfies ComponentMeta;
