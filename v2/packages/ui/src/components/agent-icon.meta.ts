import type { ComponentMeta } from "../meta";

export const agentIconMeta = {
  component: "AgentIcon",
  whenNotToUse: [{ when: "A chat with no agent selected", why: "It is a chat draft", instead: "<MessageSquare>" }],
  limits: {},
  allowedClasses: [],
  allowedStyles: [],
  example: '<AgentIcon agent="claude" />',
} satisfies ComponentMeta;
