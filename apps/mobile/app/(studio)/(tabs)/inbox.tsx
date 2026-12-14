import { useEffect, useState } from "react";
import { AppState, Linking } from "react-native";
import { pushBlockedRow, type PushPermission } from "@matrix-os/contracts/mobile";

import { InboxScreen } from "@/components/inbox/InboxScreen";
import { useInboxContext } from "@/lib/inbox/inbox-context";
import { readPushPermission } from "@/lib/push-permission-timing";

export default function InboxTab() {
  const { inbox, computerCount, viewOf } = useInboxContext();
  const [permission, setPermission] = useState<PushPermission | null>(null);
  useEffect(() => {
    let active = true;
    const read = () => {
      void readPushPermission().then((value) => {
        if (active) setPermission(value);
      });
    };
    read();
    // Coming back from Settings: the row clears as soon as notifications are on.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") read();
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  return (
    <InboxScreen
      inbox={inbox}
      computerCount={computerCount}
      viewOf={viewOf}
      blockedRow={permission ? pushBlockedRow(permission, "native") : null}
      onOpenNotificationSettings={() => void Linking.openSettings()}
    />
  );
}
