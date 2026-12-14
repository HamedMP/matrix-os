import type { ComponentMeta } from "../meta";

export const placeTabMeta = {
  component: "PlaceTab",
  whenNotToUse: [
    {
      when: "Switching between sections of one page (Overview, Work, Projects)",
      why: "Place tabs are open places that persist and can be closed; page sections are not.",
      instead: "<PageTabs>",
    },
  ],
  limits: { maxLabelChars: 40 },
  allowedClasses: [],
  allowedStyles: [],
  example: "<PlaceTab icon={<Cloud />} label={computer.name} active onSelect={select} onClose={close} />",
} satisfies ComponentMeta;
