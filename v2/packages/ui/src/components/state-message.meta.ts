import type { ComponentMeta } from "../meta";

export const stateMessageMeta = {
  component: "StateMessage",
  whenNotToUse: [
    {
      when: "A first-run empty page that sells what goes there",
      why: "Onboarding empty states use the brand colour and a page-sized layout.",
      instead: "the library EmptyState",
    },
    {
      when: "An error the person can fix inline, next to a field",
      why: "Inline errors belong beside the control they explain.",
      instead: "the field's error text",
    },
  ],
  limits: { maxLabelChars: 60 },
  aliases: ["empty state", "error state", "loading state", "offline state", "no access"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<StateMessage tone="failed" icon={<Lock />} title="You don\'t have access" body="Matrix only opens files inside your home folder." />',
} satisfies ComponentMeta;
