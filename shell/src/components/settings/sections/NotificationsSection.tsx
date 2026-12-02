"use client";

import { useMemo } from "react";
import { createNotificationSettingsClient } from "@matrix-os/contracts/notifications";
import { NotificationSettingsPanel } from "@matrix-os/ui";
import { getGatewayUrl } from "@/lib/gateway";
import { useShellAuthIdentity } from "@/lib/shell-auth-identity";

export function NotificationsSection() {
  const gateway = getGatewayUrl();
  const { isLoaded, userId, sessionId } = useShellAuthIdentity();
  const client = useMemo(() => createNotificationSettingsClient((path, request) => {
    if (getGatewayUrl() !== gateway) throw new Error("Notification settings unavailable");
    const timeout = AbortSignal.timeout(10_000);
    return fetch(`${gateway}${path}`, { ...request, credentials: "same-origin", redirect: "error",
      signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout });
  }), [gateway, userId, sessionId]);
  return <section className="space-y-5" aria-label="Notifications">
    <div>
      <h2 className="text-lg font-medium text-foreground">Notifications</h2>
      <p className="text-sm text-muted-foreground">Manage alerts for this Matrix computer.</p>
    </div>
    {isLoaded && userId ? <NotificationSettingsPanel key={`${userId}:${sessionId}:${gateway}`} client={client} />
      : <p className="text-sm text-muted-foreground">Connect to a Matrix computer to manage notifications.</p>}
  </section>;
}
