import { useQuery } from "@tanstack/react-query";
import type { PushPermission } from "@matrix-os/contracts/mobile";

import { NotificationsSettingsView } from "@/components/settings/NotificationsSettingsView";
import { StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { readPushPermission } from "@/lib/push-permission-timing";
import { useNotificationComputer } from "@/lib/use-notification-computer";
import { useNotificationPreferences } from "@/lib/use-notification-preferences";

const PUSH_STATE: Record<PushPermission, string> = {
  granted: "Push alerts are allowed on this phone",
  denied: "Push alerts are turned off in the phone's settings",
  undetermined: "Push alerts are not set up on this phone yet",
  unsupported: "Push alerts are not available on this device",
};

/**
 * M12.6 Notifications `3233:10874`. The controls are today's notification
 * settings (spec 652 preferences on the selected computer), so every switch
 * here is backed by a stored preference.
 */
export default function StudioNotificationsScreen() {
  const computer = useNotificationComputer();
  const settings = useNotificationPreferences(computer.client, computer.key);
  const permission = useQuery({ queryKey: ["studio-settings", "push-permission"], queryFn: readPushPermission, staleTime: 0 });
  return (
    <StudioSettingsScreen
      backLabel="Settings"
      title="Notifications"
      subtitle={permission.data ? PUSH_STATE[permission.data] : undefined}
      scroll={false}
    >
      <NotificationsSettingsView key={computer.key} computer={computer} settings={settings} />
    </StudioSettingsScreen>
  );
}
