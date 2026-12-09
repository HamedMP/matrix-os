"use client";

import { useMemo } from "react";
import { AccountEventsHost, createAccountEventsClient } from "@matrix-os/ui/ai-accounts";
import { getGatewayUrl } from "@/lib/gateway";
import { useStudioLifecycleEnabled } from "@/lib/billing";
import { ShellNotificationPortal } from "../ShellNotificationPortal";

const HARNESS_LABELS: Readonly<Record<string, string>> = { claude: "Claude", codex: "Codex" };

/**
 * Web Desktop and Web Canvas · the 5.6 switch toast and the 5.6b dialog
 * (spec 2792 LC-19), while the lifecycle flag is on.
 */
export function ShellAccountEvents() {
  const enabled = useStudioLifecycleEnabled();
  const client = useMemo(
    () => createAccountEventsClient((path, init) => fetch(`${getGatewayUrl()}${path}`, { ...init, cache: "no-store" })),
    [],
  );
  if (!enabled) return null;
  return <AccountEventsHost client={client} notificationHost={ShellNotificationPortal} harnessLabel={(harness) => HARNESS_LABELS[harness] ?? harness} />;
}
