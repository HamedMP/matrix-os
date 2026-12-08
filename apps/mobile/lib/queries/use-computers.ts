import { useAuth } from "@clerk/clerk-expo";
import { useQuery } from "@tanstack/react-query";

import { fetchComputers, mobileQueryKeys } from "@/lib/requests";

/** Owned computers report every 30 s and turn offline after 90 s, so the list follows them. */
const COMPUTERS_REFRESH_MS = 30_000;

/** The owner's computers, connected servers included (spec 2707). */
export function useComputers() {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  return useQuery({
    queryKey: mobileQueryKeys.computers(userId ?? "signed-out"),
    enabled: Boolean(isLoaded && isSignedIn && userId),
    // Only while a screen shows the list; never in the background.
    refetchInterval: COMPUTERS_REFRESH_MS,
    refetchIntervalInBackground: false,
    queryFn: async () => {
      const token = await getToken();
      if (!token) throw new Error("Computers unavailable. Try again.");
      return fetchComputers(token);
    },
  });
}
