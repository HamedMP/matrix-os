import type { ComponentMeta } from "../meta";

export const terminalLookPickerMeta = {
  component: "TerminalLookPicker",
  whenNotToUse: [
    {
      when: "Choosing the app's colour theme",
      why: "These previews show terminal colours only; the app theme changes every surface.",
      instead: "<ChoiceCards> in Settings › Appearance",
    },
  ],
  limits: { maxLabelChars: 24 },
  aliases: ["Pick a terminal look", "terminal themes"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<TerminalLookPicker label="Terminal look" options={looks} value={look} onValueChange={setLook} />',
} satisfies ComponentMeta;
