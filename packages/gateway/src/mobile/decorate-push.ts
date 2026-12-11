import {
  MOBILE_ACTION_MAX_DIFF_LINES,
  MOBILE_ACTION_TOKEN_TTL_MS,
  MOBILE_APPROVAL_CATEGORY,
  type PushApprovalPayload,
} from "@matrix-os/contracts/mobile";

import type { ActionTokenStore, ApprovalBinding, DeviceStore } from "./action-tokens.js";
import { sha256Hex } from "./device-proof.js";
import type { MobileFeatureGate } from "./feature-gate.js";

/** What WS-4 tells the push composer about the approval behind an attention push. */
export interface PushApprovalFacts {
  binding: ApprovalBinding;
  /** Lines in the diff; over 200 offers only Open in Matrix. */
  diffLines: number;
  /** A structured, human-decidable approval (APR-6); otherwise no action buttons. */
  humanDecidable: boolean;
  expiresAt: number;
}

export interface PushDecoration {
  categoryId?: string;
  /** Groups notifications per computer on the Lock Screen. */
  threadId?: string;
  mobileAction?: PushApprovalPayload;
}

export interface DecoratePushInput {
  ownerId: string;
  pushToken: string;
  approval: PushApprovalFacts | null;
}

export interface DecoratePushDeps {
  tokens: ActionTokenStore;
  devices: DeviceStore;
  gate: MobileFeatureGate;
  threadId: string | undefined;
  now?: () => number;
}

/**
 * `mobile.decoratePush` (spec 2794 §7): adds the category, thread id and a
 * single-use action token, only for an iOS device that registered `actions_v1`,
 * only for a human-decidable approval with at most 200 diff lines. Anything
 * else gets a plain push (thread id only), so older apps and older
 * computers keep working.
 */
export function createPushDecorator(deps: DecoratePushDeps) {
  const now = deps.now ?? Date.now;
  return async function decoratePush(input: DecoratePushInput): Promise<PushDecoration> {
    const plain: PushDecoration = deps.threadId ? { threadId: deps.threadId } : {};
    const facts = input.approval;
    if (!facts || !facts.humanDecidable || facts.diffLines > MOBILE_ACTION_MAX_DIFF_LINES) return plain;
    if (!await deps.gate.isEnabled("ws17_push_actions")) return plain;
    const deviceTokenHash = sha256Hex(input.pushToken);
    const device = await deps.devices.get(deviceTokenHash);
    if (!device || device.ownerId !== input.ownerId || !device.capabilities.includes("actions_v1")) return plain;
    const expiresAt = Math.min(now() + MOBILE_ACTION_TOKEN_TTL_MS, facts.expiresAt);
    if (expiresAt <= now()) return plain;
    const minted = await deps.tokens.mint({
      ownerId: input.ownerId,
      deviceTokenHash,
      approval: facts.binding,
      allowed: ["approve", "deny"],
      expiresAt,
    });
    // No token: the owner has no iOS registration for this device (Android never gets
    // buttons, whatever it once registered), or no room for another live token.
    if (!minted) return plain;
    return {
      ...plain,
      categoryId: MOBILE_APPROVAL_CATEGORY,
      mobileAction: {
        v: 1,
        approvalId: facts.binding.approvalId,
        revision: facts.binding.revision,
        actionToken: minted.token,
        diffLines: facts.diffLines,
      },
    };
  };
}

export type PushDecorator = ReturnType<typeof createPushDecorator>;
