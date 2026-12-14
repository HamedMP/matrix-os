import type { ComponentMeta } from "../meta";

export const iconButtonMeta = {
  component: "IconButton",
  whenNotToUse: [
    {
      when: "The action needs words to be understood (a first-time or destructive action)",
      why: "Icons alone are guessed; a tooltip only helps after hovering.",
      instead: "<Button> with an icon and a label",
    },
  ],
  aliases: ["toolbar button", "icon action"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<IconButton label="Toggle sidebar" icon={<PanelLeft />} active={open} onClick={toggle} />',
} satisfies ComponentMeta;
