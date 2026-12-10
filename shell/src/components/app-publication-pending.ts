import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { STORE_PENDING_RECHECK_DELAYS_MS } from "@matrix-os/contracts/store";
import type { AppDocumentSource } from "@/components/app-viewer-helpers";
import { openAppSession } from "@/lib/app-session";

/**
 * The gateway refuses a Store app's documents with 409 while its last install or update is not
 * settled (gateway `publication-settlement.ts`). That is the only 409 an app document answers.
 */
export function isPublicationPendingAnswer(source: AppDocumentSource, response: Response): boolean {
  return source.kind === "runtime" && response.status === 409;
}

/** Asks for the app's session again (refused while pending), then runs `then` whatever the answer. */
function reopenSession(slug: string, gatewayUrl: string, then: () => void): void {
  openAppSession(slug, { gatewayUrl })
    .catch((error: unknown) => console.warn("[app-viewer] session retry failed:", slug, error instanceof Error ? error.message : String(error)))
    .finally(then);
}

/**
 * While the window shows a pending app (`pendingUrl` is its refused document), asks again after
 * each of STORE_PENDING_RECHECK_DELAYS_MS: the session first, then the document, by bumping the
 * viewer's reload key. After the last it stops: `stalled` until `checkAgain`.
 */
export function useRetryWhilePublicationPending(
  slug: string | null, pendingUrl: string | null, gatewayUrl: string, reload: Dispatch<SetStateAction<number>>,
): { stalled: boolean; checkAgain(): void } {
  const key = slug && pendingUrl ? pendingUrl : "";
  const [tries, setTries] = useState({ key: "", count: 0 });
  // Settled: the same document going pending again later starts its checks over (Codex r12 P3-1).
  if (!key && tries.key) setTries({ key: "", count: 0 });
  const count = tries.key === key ? tries.count : 0;
  const delay = key ? STORE_PENDING_RECHECK_DELAYS_MS[count] : undefined;
  useEffect(() => {
    if (!slug || delay === undefined) return;
    let cancelled = false;
    const timer = setTimeout(() => reopenSession(slug, gatewayUrl, () => {
      if (cancelled) return;
      setTries({ key, count: count + 1 });
      reload(previous => previous + 1);
    }), delay);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [slug, key, count, delay, gatewayUrl, reload]);
  return {
    stalled: key !== "" && delay === undefined,
    checkAgain: () => {
      if (!slug) return;
      reopenSession(slug, gatewayUrl, () => { setTries({ key, count: 0 }); reload(previous => previous + 1); });
    },
  };
}
