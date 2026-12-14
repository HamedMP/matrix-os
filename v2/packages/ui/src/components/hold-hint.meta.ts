import type { ComponentMeta } from "../meta";

export const holdHintMeta = {
  component: "HoldHint",
  whenNotToUse: [
    {
      when: "Telling the person that something finished or failed",
      why: "HoldHint only explains a gesture in progress (hold or press again); results need a lasting place.",
      instead: "an inline status or the Needs you inbox",
    },
  ],
  limits: { maxLabelChars: 32 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<HoldHint label="Hold ⌘Q to quit" visible={visible} />',
} satisfies ComponentMeta;
