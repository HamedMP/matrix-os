import { useAuth } from "@clerk/clerk-expo";
import { useQuery } from "@tanstack/react-query";

import { fetchComputers, mobileQueryKeys } from "@/lib/requests";

/** The owner's computers, connected servers included (spec 2707). */
export function useComputers() {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  return useQuery({
    queryKey: mobileQueryKeys.computers(userId ?? "signed-out"),
    enabled: Boolean(isLoaded && isSignedIn && userId),
    queryFn: async () => {
      const token = await getToken();
      if (!token) throw new Error("Computers unavailable. Try again.");
      return fetchComputers(token);
    },
  });
}
