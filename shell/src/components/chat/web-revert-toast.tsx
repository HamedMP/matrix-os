"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { CanonicalChatRewind } from "@matrix-os/contracts";
import { rewoundMessagesLabel } from "@matrix-os/ui";
import { Button } from "@/components/ui/button";
import { ShellNotificationCard } from "../ShellNotificationCard";
import { ShellNotificationPortal } from "../ShellNotificationPortal";

const NOTICE_MS = 8_000;

/**
 * The toast after a keyboard "Revert to this turn" (⌘⌫ in the 5.12 turn menu), in the shared shell notification stack.
 * Undo undoes that exact rewind through the existing rewind undo route. One toast at a time; it leaves after 8 s.
 */
export function useWebRevertToast(undo: (rewind: CanonicalChatRewind) => void): { show(rewind: CanonicalChatRewind): void; toast: ReactNode } {
  const [shown, setShown] = useState<CanonicalChatRewind | null>(null);
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  return {
    show: setShown,
    toast: shown ? (
      <ShellNotificationPortal>
        <ShellNotificationCard role="status"
          className="flex !w-auto items-center gap-3 rounded-xl border bg-popover px-4 py-2 text-sm text-popover-foreground shadow-lg">
          <span>{rewoundMessagesLabel(shown.hiddenMessages)}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => { setShown(null); undo(shown); }}>Undo</Button>
        </ShellNotificationCard>
      </ShellNotificationPortal>
    ) : null,
  };
}
