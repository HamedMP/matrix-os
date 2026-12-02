import { useAuth } from "@clerk/clerk-expo";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AppOsScope } from "@matrix-os/contracts/app-os";

import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { fetchAppGrants, revokeAppGrant } from "@/lib/requests/app-grants";

/** Powers the owner approved for apps on the active computer. */
export function useAppPermissions() {
  const { getToken } = useAuth();
  const queryClient = useQueryClient();
  const { gatewayUrl, ready, userId, computerKey, isComputerError } = useActiveGateway();
  const queryKey = ["mobile", "settings", "app-permissions", userId, computerKey];
  const grants = useQuery({
    queryKey,
    enabled: ready,
    // An approval can be given at any time from an open app.
    refetchOnMount: "always",
    queryFn: async () => {
      if (!gatewayUrl) throw new Error("App permissions unavailable. Try again.");
      return fetchAppGrants(getToken, gatewayUrl);
    },
  });
  const revoke = useMutation({
    mutationFn: async ({ app, scope }: { app: string; scope: AppOsScope }) => {
      if (!gatewayUrl) throw new Error("The permission could not be revoked. Try again.");
      await revokeAppGrant(getToken, gatewayUrl, app, scope);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });
  return { apps: grants.data?.apps, isError: isComputerError || grants.isError, reload: grants.refetch, revoke };
}
