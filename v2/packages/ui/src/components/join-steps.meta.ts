import type { ComponentMeta } from "../meta";

export const joinStepsMeta = {
  component: "JoinSteps",
  whenNotToUse: [
    {
      when: "Showing the state of an agent, terminal or computer",
      why: "Join steps describe a short setup sequence that ends; running work uses status colours.",
      instead: "<StatusPill> or <StatusDot>",
    },
    {
      when: "A multi-page wizard the person moves through",
      why: "Join steps report work Matrix does on its own; they are not navigation.",
      instead: "a form page with its own buttons",
    },
  ],
  limits: { maxLabelChars: 24 },
  aliases: ["progress steps", "setup steps", "checklist"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<JoinSteps steps={[{ label: "Checking SSH", state: "done" }, { label: "Installing matrix-core", state: "running" }, { label: "Joined", state: "waiting" }]} />',
} satisfies ComponentMeta;
