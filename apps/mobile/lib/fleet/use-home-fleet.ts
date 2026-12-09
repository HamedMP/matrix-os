import { useQuery, useQueryClient } from "@tanstack/react-query";
import { homeComputer, missionOnlyNeedsYou, type MobilePendingPermission, type MobileReclaimProposal } from "@matrix-os/contracts/mobile";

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

/** M17.9: memory pressure and job-computer suggestions on the home computer, with the actions; null until it serves them. */
export function useHomeCapacity() {
  const client = useMobileClient();
  const queryClient = useQueryClient();
  const home = homeComputer(useStudioComputers().computers);
  const capacity = useQuery({
    queryKey: ["capacity", home?.id ?? ""],
    queryFn: () => client.computer(home!.id).agents.capacity(),
    enabled: home !== null,
    refetchInterval: 30_000,
    retry: (failures, error) => !(error instanceof FeatureUnsupportedError) && failures < 1,
  });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["capacity", home?.id ?? ""] });
  return {
    capacity: capacity.data ?? null,
    reclaim: async (proposal: MobileReclaimProposal, itemIds: string[] | null) => {
      if (!home) throw new Error("No home computer");
      await client.computer(home.id).agents.reclaim(proposal, itemIds);
      refresh();
    },
    approveJob: async (goalId: string, jobLabel: string) => {
      if (!home) throw new Error("No home computer");
      await client.computer(home.id).agents.approveJobComputer(goalId, jobLabel);
      refresh();
    },
  };
}
