/**
 * Growth email port (spec 2793 R-WL-5, Q14). The provider adapter waits on
 * Hamed's email provider decision; until then no mailer is configured, the
 * outbox stays pending and the owner reaches 81.2 from the in-app notice.
 * Implementations get 10 s, forward the delivery idempotency key to the
 * provider, and throw `GrowthMailError` with a stable code.
 */
export interface GrowthMailer {
  sendWaitlistInvite(input: {
    to: string; claimUrl: string; regionLabel: string; expiresAt: string; idempotencyKey: string; signal: AbortSignal;
  }): Promise<void>;
}

export class GrowthMailError extends Error {
  constructor(readonly code: 'provider_unavailable' | 'provider_rejected' | 'timeout') {
    super(code);
    this.name = 'GrowthMailError';
  }
}

export const GROWTH_MAIL_TIMEOUT_MS = 10_000;
