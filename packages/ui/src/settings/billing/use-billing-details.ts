import { useCallback, useEffect, useState } from "react";
import { BillingDetailsSchema, type BillingDetails } from "@matrix-os/contracts/lifecycle";

export type BillingDetailsLoader = (cursor: string | null, signal: AbortSignal) => Promise<unknown>;

/** First page on mount, more on demand; a failed page keeps what was already shown. */
export function useBillingDetails(load: BillingDetailsLoader) {
  const [details, setDetails] = useState<BillingDetails | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    load(null, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]))
      .then((value) => {
        if (controller.signal.aborted) return;
        const parsed = BillingDetailsSchema.safeParse(value);
        if (parsed.success) setDetails(parsed.data);
        else setFailed(true);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[billing] details unavailable", error instanceof Error ? error.name : typeof error);
        setFailed(true);
      });
    return () => controller.abort();
  }, [load]);

  const loadMore = useCallback(async () => {
    if (!details?.nextCursor) return;
    setLoadingMore(true);
    try {
      const parsed = BillingDetailsSchema.parse(await load(details.nextCursor, AbortSignal.timeout(15_000)));
      setDetails({ ...parsed, renewsAt: details.renewsAt, paymentMethod: details.paymentMethod, invoices: [...details.invoices, ...parsed.invoices].slice(0, 120) });
    } catch (error: unknown) {
      console.warn("[billing] more invoices unavailable", error instanceof Error ? error.name : typeof error);
      setFailed(true);
    } finally {
      setLoadingMore(false);
    }
  }, [details, load]);

  return { details, failed, loadingMore, loadMore };
}
