import type { ReactNode } from "react";
import type { FreeOfferState } from "@matrix-os/contracts/lifecycle";

/**
 * The Free card's place on L4.1 (spec 2792 LC-5). `open` renders the Free
 * card; `full` and `closed` render the replacement WS-16 mounts (its
 * `WaitlistCard`, 81.1); `unavailable`, or no replacement yet, renders
 * nothing. Never an error. `null` state means offers are still loading: the
 * Free card is shown from the bundled catalog meanwhile, so nothing shifts
 * when the common `open` answer arrives.
 */
export interface FreeOfferSlotProps {
  state: FreeOfferState | null;
  freeCard: ReactNode;
  /** WS-16 `WaitlistCard` mount (81.1). */
  waitlist?: (state: "full" | "closed") => ReactNode;
}

export function FreeOfferSlot({ state, freeCard, waitlist }: FreeOfferSlotProps) {
  if (state === null || state === "open") return <>{freeCard}</>;
  if (state === "unavailable") return null;
  return <>{waitlist?.(state) ?? null}</>;
}
