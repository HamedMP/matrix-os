import type { ComponentMeta } from "../meta";

export const buttonMeta = {
  component: "Button",
  whenNotToUse: [
    {
      when: "Moving to another place or page",
      why: "A button announces an action; navigation must be a link so it can be opened, copied and restored.",
      instead: "<Link> from @tanstack/react-router, or <SidebarRow render={<Link />}>",
    },
    {
      when: "The action has only an icon",
      why: "An icon-only button needs an accessible label and a tooltip; IconButton always provides both.",
      instead: "<IconButton label=… icon=… />",
    },
  ],
  limits: {
    maxLabelChars: 24,
    maxPerView: { prop: "variant", value: "primary", max: 1 },
  },
  aliases: ["CTA", "action"],
  replaces: ["button"],
  allowedClasses: [
    "m-*",
    "mt-*",
    "mr-*",
    "mb-*",
    "ml-*",
    "mx-*",
    "my-*",
    "w-*",
    "min-w-*",
    "self-*",
    "shrink-0",
    "grow",
    "flex-1",
  ],
  allowedStyles: [],
  example: '<Button variant="primary"><SquareTerminal />New terminal</Button>',
} satisfies ComponentMeta;
