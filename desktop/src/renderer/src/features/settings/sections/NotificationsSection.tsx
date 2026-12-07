import { NotificationSettingsPanel } from "@matrix-os/ui";
import type { NotificationSettingsClient } from "@matrix-os/contracts/notifications";
import { useMemo } from "react";
import { invoke } from "../../../lib/operator";
import { useConnection } from "../../../stores/connection";
import { SettingsSectionHeader } from "./section-kit";

export default function NotificationsSection() {
  const connected = useConnection(state => Boolean(state.api));
  const runtimeSlot = useConnection(state => state.runtimeSlot);
  const authGeneration = useConnection(state => state.authGeneration);
  const client = useMemo<NotificationSettingsClient>(() => {
    const session = { runtimeSlot, authGeneration };
    return {
      getPreferences: signal => { signal.throwIfAborted(); return invoke("notifications:get-preferences", session); },
      putPreferences: (signal, preferences) => {
        signal.throwIfAborted(); return invoke("notifications:update-preferences", { ...session, preferences });
      },
      listDevices: signal => { signal.throwIfAborted(); return invoke("notifications:list-devices", session); },
      patchDevice: (signal, deviceId, patch) => {
        signal.throwIfAborted(); return invoke("notifications:update-device", { ...session, deviceId, patch });
      },
      sendTest: (signal, deviceId) => {
        signal.throwIfAborted(); return invoke("notifications:send-test", { ...session, deviceId });
      },
    };
  }, [runtimeSlot, authGeneration]);
  return <>
    <SettingsSectionHeader title="Notifications" description="Manage alerts for this Matrix computer." />
    {connected ? <NotificationSettingsPanel key={`${runtimeSlot}:${authGeneration}`} client={client} groupHeading="h4" />
      : <p className="text-sm text-muted-foreground">Connect to a Matrix computer to manage notifications.</p>}
  </>;
}
