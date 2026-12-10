import { defineStudioV2Port, type StudioV2ModuleContext, type StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import type { ApprovalDecisionPort } from "./approval-port.js";
import type { PushApprovalFacts } from "./decorate-push.js";
import { STUDIO_V2_FEATURE_GATE_PORT } from "./feature-gate.js";
import { createMobileServices } from "./services.js";

/**
 * What WS-4 provides on the `agents.approvals` port (coordinator D20): its
 * single approval writer, and, optionally, the approval behind an attention
 * push so the push can carry Approve/Deny.
 */
export interface AgentApprovalsPort extends ApprovalDecisionPort {
  approvalForPush?: (attention: unknown) => Promise<PushApprovalFacts | null>;
}

export const AGENT_APPROVALS_PORT = defineStudioV2Port<AgentApprovalsPort>("agents.approvals");

/**
 * WS-17 gateway module (spec 2794 §7): mobile device capabilities, push action
 * tokens and the push decorator. Routes answer 503 while their flags are off or
 * WS-4's port is missing; pushes stay plain without it.
 */
export async function startMobileStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  // Read the port at request time: WS-4 may start after this module.
  const approvals = () => ctx.ports.get(AGENT_APPROVALS_PORT);
  const services = createMobileServices({
    ownerDb: ctx.ownerKysely ?? ctx.kysely,
    handle: ctx.handle ?? ctx.env.MATRIX_HANDLE,
    runtimeSlot: ctx.env.MATRIX_RUNTIME_SLOT,
    ownerIds: ctx.ownerIds,
    approvals,
    // PostHog flags through WS-2's gate (spec 2773 F1); fail closed until it is provided.
    flags: () => ctx.ports.get(STUDIO_V2_FEATURE_GATE_PORT),
    resolveApproval: async (attention) => (await approvals()?.approvalForPush?.(attention)) ?? null,
  });
  try {
    await services.ready;
    // The composer can seal registration while the schema is still upgrading.
    // Install buttons only after both routes are registered.
    services.register(ctx.app);
    ctx.pushAdapter.setDecorator(services.decorateAttention);
  } catch (error: unknown) {
    await services.close();
    throw error;
  }
  return {
    close: async () => {
      ctx.pushAdapter.setDecorator(null);
      await services.close();
    },
  };
}
