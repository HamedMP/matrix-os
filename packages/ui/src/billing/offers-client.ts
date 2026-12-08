import { BillingOffersSchema, type BillingOffers } from "@matrix-os/contracts/lifecycle";

/**
 * swarm-stub: @matrix-os/client `billing.offers` from WS-2 (client skeleton).
 * Reads `GET /billing/offers` with a 10 s deadline. Any failure answers null,
 * and the Free card then stays as rendered from the catalog.
 */
export async function fetchBillingOffers(
  fetcher: (input: string, init: RequestInit) => Promise<Response>,
  url = "/billing/offers",
): Promise<BillingOffers | null> {
  try {
    const res = await fetcher(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const parsed = BillingOffersSchema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  } catch (error: unknown) {
    console.warn("[billing] offers unavailable", error instanceof Error ? error.name : typeof error);
    return null;
  }
}
