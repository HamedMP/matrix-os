import type { HoldView } from '@matrix-os/contracts/growth';
import { IDLE_SLEEP_AFTER_MS } from '../substrates/metal-sleeper.js';

/** Shared projection for the claim link and the in-app hold. */
export function projectHoldView(input: {
  hold: Pick<HoldView, 'state' | 'expiresAt'>;
  region: HoldView['region'];
  at: Date;
  sleepAfterMinutes?: number;
}): HoldView {
  return {
    region: input.region, state: input.hold.state, expiresAt: input.hold.expiresAt,
    serverNow: input.at.toISOString(), sleepAfterMinutes: input.sleepAfterMinutes ?? IDLE_SLEEP_AFTER_MS / 60_000,
  };
}
