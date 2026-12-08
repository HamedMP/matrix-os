/** A claim already in flight when the hold expires still wins within this grace. */
export const HOLD_CLAIM_GRACE_MS = 2 * 60_000;
/** A claimed hold keeps its place until the owner is admitted, at most this long. */
export const CLAIMED_HOLD_RESERVE_MS = 30 * 60_000;
