"use client";

import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { AppDocumentSource } from "@/components/app-viewer-helpers";
import { openAppSession } from "@/lib/app-session";

/** How often a window checks again while its app is settling (My apps uses the same 5 s). */
const PENDING_RECHECK_MS = 5_000;

/**
 * The gateway refuses a Store app's documents with 409 while its last install or update is not
 * settled (gateway `publication-settlement.ts`). That is the only 409 an app document answers.
 */
export function isPublicationPendingAnswer(source: AppDocumentSource, response: Response): boolean {
  return source.kind === "runtime" && response.status === 409;
}

/**
 * While the window shows a pending app, asks again every 5 s: the session first (the gateway
 * refused it while pending), then the document, by bumping the viewer's reload key. `attempt` is
 * that key, so each refused answer schedules the next try.
 */
export function useRetryWhilePublicationPending(
  slug: string | null, pending: boolean, attempt: number, gatewayUrl: string, reload: Dispatch<SetStateAction<number>>,
): void {
  useEffect(() => {
    if (!slug || !pending) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      openAppSession(slug, { gatewayUrl })
        .catch((error: unknown) => console.warn("[app-viewer] session retry failed:", slug, error instanceof Error ? error.message : String(error)))
        .finally(() => { if (!cancelled) reload(key => key + 1); });
    }, PENDING_RECHECK_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [slug, pending, attempt, gatewayUrl, reload]);
}

/** Shown in place of the app frame until the computer has settled the app (Figma: My apps' note). */
export function AppPublicationPending() {
  return (
    <div role="status" className="flex h-full w-full flex-col items-center justify-center gap-2 p-8 text-center">
      <p className="text-sm font-medium">Finishing the install</p>
      <p className="max-w-sm text-xs text-muted-foreground">This app opens once this computer confirms its install or update.</p>
    </div>
  );
}
