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

/** Which machine catalog checkout sells here; plan cards show this one, so they never promise more memory than checkout delivers. */
export const MACHINE_CATALOGS = ["current", "studio-v2"] as const;
export type MachineCatalog = (typeof MACHINE_CATALOGS)[number];

/**
 * Whether a Builder bought now can be built now. Studio v2 Builder is a VM on
 * Matrix bare metal and never runs anywhere else: with no room it is a
 * waitlist in every region ("Available soon, you're in line"), and checkout
 * answers 409 `builder_waitlist`.
 */
export const BUILDER_AVAILABILITIES = ["available", "waitlist"] as const;
export type BuilderAvailability = (typeof BUILDER_AVAILABILITIES)[number];

export const BuilderOfferSchema = z.object({
  availability: z.enum(BUILDER_AVAILABILITIES),
}).strict();
export type BuilderOffer = z.infer<typeof BuilderOfferSchema>;

export const BillingOffersSchema = z.object({
  free: FreeOfferSchema,
  /** Absent from a platform older than the Builder waitlist: read as available. */
  builder: BuilderOfferSchema.optional(),
  catalog: z.enum(MACHINE_CATALOGS),
  observedAt: z.iso.datetime(),
}).strict();
export type BillingOffers = z.infer<typeof BillingOffersSchema>;
