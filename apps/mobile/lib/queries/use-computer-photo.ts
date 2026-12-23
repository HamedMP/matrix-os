import { useQuery } from "@tanstack/react-query";

import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { fetchPhotoSource, mobileQueryKeys } from "@/lib/requests";

/** Where the native image view reads a photo on the computer from. It is not checked first, so a list of photos stays quick. */
export function useComputerPhoto(path: string) {
  const { authEnabled, userId, computerKey, ready, session, isComputerPending } = useActiveGateway();
  const photo = useQuery({
    queryKey: mobileQueryKeys.computerPhoto(userId, computerKey, path),
    enabled: ready && Boolean(path),
    gcTime: 0,
    queryFn: async () => {
      const gateway = await session();
      if (!gateway) throw new Error("Photo unavailable.");
      return fetchPhotoSource(gateway.token, gateway.gatewayUrl, path);
    },
  });
  return { photo: photo.data, isPending: authEnabled && (isComputerPending || (ready && photo.isPending)) };
}
