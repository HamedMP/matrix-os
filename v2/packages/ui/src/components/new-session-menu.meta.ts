import type { ComponentMeta } from "../meta";

export const newSessionMenuMeta = {
  component: "NewSessionMenu",
  whenNotToUse: [{ when: "The only action opens an empty shell", why: "There is no choice", instead: "<QuickStart>" }],
  limits: {},
  allowedClasses: [],
  allowedStyles: [],
  example:
    "<NewSessionMenu trigger={trigger} target={computerId} listAgents={list} onTerminal={terminal} onAgent={agent} onNewSpace={space} />",
} satisfies ComponentMeta;
