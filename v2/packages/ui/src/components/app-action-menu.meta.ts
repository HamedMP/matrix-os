import type { ComponentMeta } from "../meta";

export const appActionMenuMeta = {
  component: "AppActionMenu",
  whenNotToUse: [
    { when: "One available action", why: "A single command can be visible in the row.", instead: "<Button>" },
  ],
  allowedClasses: [],
  allowedStyles: [],
  example: "<AppActionMenu name={app.name} actions={actions} />",
} satisfies ComponentMeta;
