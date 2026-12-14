import type { ComponentMeta } from "../meta";

export const sessionTreeRowMeta = {
  component: "SessionTreeRow",
  whenNotToUse: [
    { when: "A file or settings row", why: "Its indicators describe running sessions", instead: "<ListRow>" },
  ],
  limits: {},
  allowedClasses: [],
  allowedStyles: [],
  example: "<ul><SessionTreeRow session={session} now={now} /></ul>",
} satisfies ComponentMeta;
