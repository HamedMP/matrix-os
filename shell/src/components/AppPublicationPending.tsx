"use client";

import { Button } from "@/components/ui/button";

/**
 * Shown in place of the app frame until the computer has settled the app (the same state as My
 * apps' note). Once the window has stopped asking on its own, it says so and offers Check again.
 */
export function AppPublicationPending({ stalled, onCheckAgain }: { stalled: boolean; onCheckAgain(): void }) {
  return (
    <div role="status" className="flex h-full w-full flex-col items-center justify-center gap-2 p-8 text-center">
      <p className="text-sm font-medium">Finishing the install</p>
      {stalled ? (
        <>
          <p className="max-w-sm text-xs text-muted-foreground">Still finishing. Check again later.</p>
          <Button variant="outline" size="sm" onClick={onCheckAgain}>Check again</Button>
        </>
      ) : (
        <p className="max-w-sm text-xs text-muted-foreground">This app opens once this computer confirms its install or update.</p>
      )}
    </div>
  );
}
