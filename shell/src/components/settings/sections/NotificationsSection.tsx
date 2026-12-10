"use client";

import { useMemo } from "react";
import { createNotificationSettingsClient } from "@matrix-os/contracts/notifications";
import { NotificationSettingsPanel } from "@matrix-os/ui";
import { getGatewayUrl } from "@/lib/gateway";
import { useShellAuthIdentity } from "@/lib/shell-auth-identity";

/** `studio`: Studio Settings (Figma 17.1), where the breadcrumb names the page and the 720 column frames it. */
export function NotificationsSection({ mobile, studio = false }: { mobile: boolean; studio?: boolean }) {
  const gateway = getGatewayUrl();
  const { isLoaded, userId, sessionId } = useShellAuthIdentity();
  const client = useMemo(() => createNotificationSettingsClient((path, request) => {
    if (getGatewayUrl() !== gateway) throw new Error("Notification settings unavailable");
    const timeout = AbortSignal.timeout(10_000);
    return fetch(`${gateway}${path}`, { ...request, credentials: "same-origin", redirect: "error",
      signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout });
  }), [gateway, userId, sessionId]);
  return <section className={studio ? "space-y-6" : "mx-auto w-full max-w-2xl space-y-6 px-5 py-5 md:p-6"} aria-label="Notifications">
    <div className="space-y-1">
      {mobile || studio ? null : <h2 className="text-lg font-semibold text-foreground">Notifications</h2>}
      <p className="text-sm text-muted-foreground">Manage alerts for this Matrix computer.</p>
    </div>
    {isLoaded && userId ? <NotificationSettingsPanel key={`${userId}:${sessionId}:${gateway}`} client={client} groupHeading={mobile ? "h2" : "h3"} />
      : <p className="text-sm text-muted-foreground">Connect to a Matrix computer to manage notifications.</p>}
  </section>;
}
