import { z } from "zod/v4";
import { MATRIX_HOSTED_BILLING_PLAN_SLUGS, MATRIX_HOSTED_BILLING_REGION_SLUGS } from "../billing-catalog.js";

/**
 * `GET /billing/offers` (spec 2792 LC-5). The Free card is a slot: `open`
 * renders the card, `full` and `closed` render WS-16's waitlist card in its
 * place, and `unavailable` (no free provisioner on this deployment) hides it.
 * Never an error state in the UI.
 */
export const FREE_OFFER_STATES = ["open", "full", "closed", "unavailable"] as const;
/** Signed-in read of the effective sleep policy, independent of the owner-facing offer rollout. */
export const FREE_SLEEP_OFFERS_PATH = "/billing/offers?view=free-sleep";

export type FreeOfferState = (typeof FREE_OFFER_STATES)[number];

export const FreeOfferSchema = z.object({
  state: z.enum(FREE_OFFER_STATES),
  /** Free computers are EU metal only (spec 2726, open question 17). */
  region: z.literal("eu"),
  /** The idle threshold the sleeper uses on this deployment; the Free card copy derives from it. */
  idleSleepMinutes: z.number().int().min(15).max(1440).optional(),
}).strict();
export type FreeOffer = z.infer<typeof FreeOfferSchema>;

/** Which machine catalog checkout sells here; plan cards show this one, so they never promise more memory than checkout delivers. */
export const MACHINE_CATALOGS = ["current", "studio-v2"] as const;
export type MachineCatalog = (typeof MACHINE_CATALOGS)[number];

/**
 * The memory checkout sells for one plan in one region on this deployment,
 * read from the same runtime catalog checkout uses (custom JSON included).
 */
export const OfferedMachineSchema = z.object({
  planSlug: z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS),
  regionSlug: z.enum(MATRIX_HOSTED_BILLING_REGION_SLUGS),
  memoryGb: z.number().positive().max(4096),
}).strict();
export type OfferedMachine = z.infer<typeof OfferedMachineSchema>;

export const BillingOffersSchema = z.object({
  free: FreeOfferSchema,
  catalog: z.enum(MACHINE_CATALOGS),
  /** Plan cards render this memory when present; `catalog` alone cannot describe a custom catalog. */
  machines: z.array(OfferedMachineSchema).max(64).optional(),
  observedAt: z.iso.datetime(),
}).strict();
export type BillingOffers = z.infer<typeof BillingOffersSchema>;
