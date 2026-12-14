import type { ComponentMeta } from "../meta";

export const modelPickerMeta = {
  component: "ModelPicker",
  whenNotToUse: [
    {
      when: "Choosing an AI account or provider login",
      why: "The picker is harness, model and effort for the next turn; accounts are set up in Settings.",
      instead: "Settings · Agents & providers",
    },
    {
      when: "A list of more than a few dozen models",
      why: "The popover searches but does not virtualise.",
      instead: "a dedicated model list page",
    },
  ],
  aliases: ["model selector", "harness picker"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ModelPicker groups={groups} harness="claude-code" model={model} effort="high" efforts={efforts} onSelect={choose} onEffort={setEffort} />',
} satisfies ComponentMeta;
