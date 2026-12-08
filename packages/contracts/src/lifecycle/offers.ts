import { z } from "zod/v4";

/**
 * `GET /billing/offers` (spec 2792 LC-5). The Free card is a slot: `open`
 * renders the card, `full` and `closed` render WS-16's waitlist card in its
 * place, and `unavailable` (no free provisioner on this deployment) hides it.
 * Never an error state in the UI.
 */
export const FREE_OFFER_STATES = ["open", "full", "closed", "unavailable"] as const;
export type FreeOfferState = (typeof FREE_OFFER_STATES)[number];

export const FreeOfferSchema = z.object({
  state: z.enum(FREE_OFFER_STATES),
  /** Free computers are EU metal only (spec 2726, open question 17). */
  region: z.literal("eu"),
}).strict();
export type FreeOffer = z.infer<typeof FreeOfferSchema>;

export const BillingOffersSchema = z.object({
  free: FreeOfferSchema,
  observedAt: z.iso.datetime(),
}).strict();
export type BillingOffers = z.infer<typeof BillingOffersSchema>;
