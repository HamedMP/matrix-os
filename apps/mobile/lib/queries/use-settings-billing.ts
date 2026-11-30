import { useAuth } from "@clerk/clerk-expo";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import {
  createMobileBillingPortal,
  fetchActiveComputer,
  fetchMobileBillingStatus,
  fetchMobileUpgradeStatus,
  mobileQueryKeys,
} from "@/lib/requests";

export function useSettingsBilling() {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  const queryClient = useQueryClient();
  const enabled = Boolean(isLoaded && isSignedIn && userId);
  const activeComputer = useQuery({
    queryKey: mobileQueryKeys.activeComputer(userId ?? "signed-out"),
    enabled,
    queryFn: async () => {
      const token = await getToken();
      if (!token) throw new Error("Billing information unavailable.");
      return fetchActiveComputer(token);
    },
  });
  const runtimeSlot = activeComputer.data?.runtimeSlot;
  const billing = useQuery({
    queryKey: mobileQueryKeys.billing(userId ?? "signed-out", runtimeSlot ?? "none"),
    enabled: enabled && Boolean(runtimeSlot),
    queryFn: async () => {
      const token = await getToken();
      if (!token || !runtimeSlot) throw new Error("Billing information unavailable.");
      return fetchMobileBillingStatus(token, runtimeSlot);
    },
  });
  const upgrade = useQuery({
    queryKey: mobileQueryKeys.upgrade(userId ?? "signed-out"),
    enabled,
    refetchInterval: (query) => query.state.data?.status === "complete" ? false : 5_000,
    queryFn: async () => {
      const token = await getToken();
      if (!token) throw new Error("Upgrade status unavailable.");
      return fetchMobileUpgradeStatus(token);
    },
  });
  const upgradeStatus = upgrade.data?.status;
  useEffect(() => {
    if (!userId || !runtimeSlot || (upgradeStatus !== "complete" && upgradeStatus !== "failed")) return;
    void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.activeComputer(userId) });
    void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.billing(userId, runtimeSlot) });
  }, [queryClient, runtimeSlot, upgradeStatus, userId]);
  const portal = useMutation({
    mutationFn: async () => {
      const token = await getToken();
      if (!token) throw new Error("Billing portal unavailable.");
      return createMobileBillingPortal(token);
    },
  });

  return {
    billing: billing.data,
    upgrade: upgrade.data,
    isPending: enabled && (activeComputer.isPending || (Boolean(runtimeSlot) && billing.isPending)),
    isError: activeComputer.isError || billing.isError,
    openPortal: portal.mutateAsync,
    isOpeningPortal: portal.isPending,
  };
}
