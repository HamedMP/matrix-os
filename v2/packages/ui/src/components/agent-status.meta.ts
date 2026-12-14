import type { ComponentMeta } from "../meta";

export const agentStatusMeta = {
  component: "AgentStatus",
  whenNotToUse: [{ when: "Loading a resource", why: "These marks describe a session", instead: "<StateMessage>" }],
  limits: {},
  allowedClasses: [],
  allowedStyles: [],
  example: '<AgentStatus status="working" />',
} satisfies ComponentMeta;
