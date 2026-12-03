"use client";

import { useState } from "react";
import { XIcon } from "@/lib/hugeicons";
import { Button } from "@/components/ui/button";
import { readNoticeDismissed, rememberNoticeDismissed } from "./guardian-notice-preference";

export const GUARDIAN_NOTICE_COPY =
  "Matrix watches for setup problems and may send you tips. You can turn this off in Settings.";

/**
 * One-line notice that the Onboarding Guardian may send setup tips. Closing it
 * is remembered per browser. It renders only on the client (the layer mounts
 * after hydration), so reading storage in the initializer is safe.
 */
export function GuardianNotice() {
  const [dismissed, setDismissed] = useState(readNoticeDismissed);
  if (dismissed) return null;

  return (
    <div
      role="note"
      className="pointer-events-auto flex w-full max-w-sm items-start gap-2 rounded-md border border-forest/15 bg-page-bg/95 py-2 pl-3 pr-1 text-left text-xs leading-5 text-forest/75 shadow-sm"
    >
      <p className="min-w-0 flex-1">{GUARDIAN_NOTICE_COPY}</p>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss setup tips notice"
        onClick={() => {
          rememberNoticeDismissed();
          setDismissed(true);
        }}
        className="shrink-0 text-forest/60"
      >
        <XIcon aria-hidden="true" />
      </Button>
    </div>
  );
}
