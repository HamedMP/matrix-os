import { useAuth } from "@clerk/clerk-expo";
import { useQuery } from "@tanstack/react-query";

import { fetchActiveComputer, fetchProjects, mobileQueryKeys } from "@/lib/requests";
import { HOSTED_GATEWAY_URL } from "@/lib/storage";

interface UseProjectsOptions {
  /** With false it only gives what was read before. */
  enabled?: boolean;
  /** Reads the list again even when it was read a moment ago. */
  fresh?: boolean;
}

/** The projects on the active computer. */
export function useProjects({ enabled = true, fresh = false }: UseProjectsOptions = {}) {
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
  const projects = useQuery({
    queryKey: mobileQueryKeys.projects(userId ?? "signed-out", computerKey),
    enabled: enabled && authEnabled && Boolean(computer),
    queryFn: async () => {
      if (!computer) throw new Error("Projects unavailable.");
      return fetchProjects(getToken, `${HOSTED_GATEWAY_URL}${computer.gatewayPath}`);
    },
    staleTime: fresh ? 0 : 60_000,
  });

  return {
    projects: projects.data ?? [],
    isPending: authEnabled && (
      activeComputer.isPending
      || (Boolean(computer) && projects.isPending)
    ),
    isError: activeComputer.isError || projects.isError,
    isFetching: projects.isFetching,
    /** Reads the list again, as a screen does when it regains focus. */
    refetch: () => projects.refetch(),
  };
}
