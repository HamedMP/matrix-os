import { useAuth } from "@clerk/clerk-expo";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AppOsScope } from "@matrix-os/contracts/app-os";

import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { fetchAppGrants, revokeAppGrant } from "@/lib/requests/app-grants";

const APP_PERMISSIONS_KEY = ["mobile", "settings", "app-permissions"];

/** Powers the owner approved for apps on the active computer. */
export function useAppPermissions() {
  const { getToken } = useAuth();
  const queryClient = useQueryClient();
  const { authEnabled, gatewayUrl, ready, userId, computerKey, isComputerPending, isComputerError, reloadComputer } = useActiveGateway();
  const grants = useQuery({
    queryKey: [...APP_PERMISSIONS_KEY, userId, computerKey],
    enabled: ready,
    // An approval can be given at any time from an open app.
    refetchOnMount: "always",
    queryFn: async () => {
      if (!gatewayUrl) throw new Error("App permissions unavailable. Try again.");
      return fetchAppGrants(getToken, gatewayUrl);
    },
  });
  const revoke = useMutation({
    mutationFn: async ({ computer, app, scope }: { computer: string; app: string; scope: AppOsScope }) => {
      // A revoke can wait for the network while the owner switches computers.
      if (!gatewayUrl || computer !== computerKey) throw new Error("The permission could not be revoked. Try again.");
      await revokeAppGrant(getToken, gatewayUrl, app, scope);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: APP_PERMISSIONS_KEY }),
  });
  return {
    computer: computerKey,
    apps: grants.data?.apps,
    hasNoComputer: authEnabled && !ready && !isComputerPending && !isComputerError,
    isError: isComputerError || grants.isError,
    /** Repeats what is missing. The list loads by itself once there is a computer. */
    async reload() {
      if (isComputerError || !ready) await reloadComputer();
      if (ready && grants.isError) await grants.refetch();
    },
    revoke,
  };
}
