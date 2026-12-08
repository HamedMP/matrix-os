import type { MatrixHostedBillingPlanSlug, MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";
import type { OfferedMachine } from "@matrix-os/contracts/lifecycle";

export const UNAVAILABLE_SAVED_CHECKOUT_MESSAGE =
  "This plan isn’t offered in your saved location. Choose different options to release the checkout.";

/** When the server supplies a catalog, its plan-region pairs are authoritative. */
export function isBillingPlanOffered(
  plan: MatrixHostedBillingPlanSlug,
  region: MatrixHostedBillingRegionSlug,
  machines: readonly OfferedMachine[] | undefined,
): boolean {
  return machines === undefined || machines.some((machine) => machine.planSlug === plan && machine.regionSlug === region);
}
