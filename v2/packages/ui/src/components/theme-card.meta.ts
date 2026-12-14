import type { ComponentMeta } from "../meta";

export const themeCardMeta = {
  component: "ThemeCards",
  whenNotToUse: [
    {
      when: "Choosing light, dark or system",
      why: "Theme cards pick a palette that has both a light and a dark side; the color scheme picks which side shows.",
      instead: "<ChoiceCards>",
    },
    {
      when: "Picking one colour for an icon or a project",
      why: "A theme card shows a whole palette; a single colour is a swatch.",
      instead: "<SwatchPicker>",
    },
  ],
  limits: { maxLabelChars: 24 },
  aliases: ["theme preset card", "palette card"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ThemeCards label="Theme" themes={options} value={selectedId} onValueChange={select} onDuplicate={duplicate} />',
} satisfies ComponentMeta;
