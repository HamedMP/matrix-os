import type { ComponentMeta } from "../meta";

export const appFlowMeta = {
  component: "AppFlow",
  whenNotToUse: [
    {
      when: "A destructive action",
      why: "Destructive app actions confirm inline in the affected row.",
      instead: "an inline confirmation",
    },
  ],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<AppFlow title="Install app" trigger={<Button>Get</Button>} icon={icon} open={open} onOpenChange={setOpen}>{steps}</AppFlow>',
} satisfies ComponentMeta;
