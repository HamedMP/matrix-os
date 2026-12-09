import { useQuery } from "@tanstack/react-query";
import { homeComputer, missionOnlyNeedsYou, type MobilePendingPermission } from "@matrix-os/contracts/mobile";

import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";
import { useStudioComputers } from "@/lib/studio/use-studio-computers";

/** The fleet snapshot from the home computer (M17), or null until it serves mission control. */
export function useHomeFleet() {
  const client = useMobileClient();
  const home = homeComputer(useStudioComputers().computers);
  const fleet = useQuery({
    queryKey: ["fleet", home?.id ?? ""],
    queryFn: () => client.computer(home!.id).agents.fleet(),
    enabled: home !== null,
    refetchInterval: 30_000,
    retry: (failures, error) => !(error instanceof FeatureUnsupportedError) && failures < 1,
  });
  return { home, snapshot: fleet.data ?? null };
}

/** Mission control on the home computer: blocked states the inbox does not carry (M17.1) and pending permissions (M17.4); empty until it serves them. */
export function useHomeMissionActivity() {
  const client = useMobileClient();
  const home = homeComputer(useStudioComputers().computers);
  const activity = useQuery({
    queryKey: ["mission-needs-you", home?.id ?? ""],
    queryFn: () => client.computer(home!.id).agents.activity(),
    enabled: home !== null,
    refetchInterval: 30_000,
    retry: (failures, error) => !(error instanceof FeatureUnsupportedError) && failures < 1,
  });
  /** M17.4: make a standing rule from a pending permission on the home computer. */
  const createRule = async (pending: MobilePendingPermission, scope: "agent" | "project") => {
    if (!home) throw new Error("No home computer");
    await client.computer(home.id).agents.createRule(pending, scope);
  };
  return { home, needsYou: activity.data ? missionOnlyNeedsYou(activity.data.needsYou) : [], approvals: activity.data?.approvals ?? [], createRule };
}
