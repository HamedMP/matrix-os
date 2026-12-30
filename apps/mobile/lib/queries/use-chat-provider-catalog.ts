import { useAuth } from "@clerk/clerk-expo";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";

import { fetchActiveComputer, fetchChatProviderCatalog, mobileQueryKeys } from "@/lib/requests";
import { HOSTED_GATEWAY_URL } from "@/lib/storage";

/**
 * React Query calls a failed read "pending" again on every new try. Its counts
 * keep the failure known until there is something to show.
 */
function failedWithNothingToShow(read: { data: unknown; failureCount: number; errorUpdateCount: number }): boolean {
  return read.data === undefined && (read.failureCount > 0 || read.errorUpdateCount > 0);
}

export function useChatProviderCatalog() {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  const authEnabled = Boolean(isLoaded && isSignedIn && userId);
  const activeComputer = useQuery({
    queryKey: mobileQueryKeys.activeComputer(userId ?? "signed-out"),
    enabled: authEnabled,
    queryFn: async () => {
      const token = await getToken();
      if (!token) throw new Error("Computer unavailable.");
      return fetchActiveComputer(token);
    },
  });
  const computer = activeComputer.data;
  const computerKey = computer ? `${computer.handle}:${computer.runtimeSlot}` : "none";
  const catalog = useQuery({
    queryKey: mobileQueryKeys.chatProviderCatalog(userId ?? "signed-out", computerKey),
    enabled: authEnabled && Boolean(computer),
    queryFn: async () => {
      if (!computer) throw new Error("Models unavailable.");
      return fetchChatProviderCatalog(getToken, `${HOSTED_GATEWAY_URL}${computer.gatewayPath}`);
    },
    staleTime: 60_000,
  });

  // What is missing: the computer to ask, or its models.
  const blocking = computer ? catalog : activeComputer;
  const isUnread = authEnabled && failedWithNothingToShow(blocking);

  const { refetch } = blocking;
  /** Reads the models again now, joining a read already on its way. Settles once it is answered, or not. */
  const recheck = useCallback(() => refetch({ cancelRefetch: false }), [refetch]);

  return {
    catalog: catalog.data ?? null,
    recheck,
    /** Nothing is known yet. Once a read has failed, the ones made after it hold nothing back. */
    isPending: authEnabled && !isUnread && blocking.isPending,
    /** A read failed and there are no models to show. */
    isUnread,
    isFetching: authEnabled && (activeComputer.isFetching || catalog.isFetching),
    isError: activeComputer.isError || catalog.isError,
  };
}
