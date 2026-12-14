import type { ComponentMeta } from "../meta";

export const choiceCardsMeta = {
  component: "ChoiceCards",
  whenNotToUse: [
    {
      when: "The choices cannot be shown as a picture (plain options like units or languages)",
      why: "Cards take room to show what each option looks like; without a preview they only add height.",
      instead: "a select or segmented control (added with the forms set)",
    },
  ],
  limits: { maxLabelChars: 16 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<ChoiceCards label="Theme" choices={themes} value={theme} onValueChange={setTheme} />',
} satisfies ComponentMeta;
