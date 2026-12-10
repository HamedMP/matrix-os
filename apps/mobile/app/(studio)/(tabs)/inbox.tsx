import { useEffect, useState } from "react";
import { AppState, Linking } from "react-native";
import { useRouter } from "expo-router";
import { pushBlockedRow, type PushPermission } from "@matrix-os/contracts/mobile";

import { InboxScreen } from "@/components/inbox/InboxScreen";
import { InboxInvitations } from "@/components/team-sharing/InboxInvitations";
import { MoveAgentSheet } from "@/components/fleet/MoveSheet";
import { CapacityCards } from "@/components/fleet/CapacityCards";
import { useHomeCapacity, useHomeFleet, useHomeMissionActivity } from "@/lib/fleet/use-home-fleet";
import { useInboxContext } from "@/lib/inbox/inbox-context";
import { readPushPermission } from "@/lib/push-permission-timing";

export default function InboxTab() {
  const { inbox, computerCount, viewOf } = useInboxContext();
  const router = useRouter();
  const { home, snapshot } = useHomeFleet();
  const missionItems = useHomeMissionActivity().needsYou;
  const capacity = useHomeCapacity();
  // M17.3: the agent whose Move sheet is open. Sign in opens Agents and providers.
  const [moving, setMoving] = useState<string | null>(null);
  const openFleet = () => { if (home) router.push(`/fleet/${encodeURIComponent(home.id)}` as never); };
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
    <>
    <InboxScreen
      inbox={inbox}
      computerCount={computerCount}
      viewOf={viewOf}
      invitations={<InboxInvitations />}
      blockedRow={permission ? pushBlockedRow(permission, "native") : null}
      onOpenNotificationSettings={() => void Linking.openSettings()}
      fleet={home && snapshot ? { snapshot, onOpen: openFleet } : null}
      capacity={capacity.capacity ? <CapacityCards capacity={capacity.capacity} onReclaim={capacity.reclaim} onApproveJob={capacity.approveJob} /> : null}
      mission={{ items: missionItems, onMove: (item) => setMoving(item.nodeId), onSignIn: () => router.push("/(studio)/(tabs)/more/settings/providers" as never), onOpenPage: (lineageId) => { if (home) router.push(`/agent/${encodeURIComponent(home.id)}/${encodeURIComponent(lineageId)}` as never); } }}
    />
    {home && moving ? <MoveAgentSheet computerId={home.id} nodeId={moving} onClose={() => setMoving(null)} /> : null}
    </>
  );
}
