import { useNetworkState } from "expo-network";

/**
 * M2.12: whether the phone itself is offline (no network, or a network with no
 * internet). Unknown, as while expo-network is still reading, counts as online,
 * so the screen never claims offline without a reason.
 */
export function usePhoneOffline(): boolean {
  // No state yet (or no native module, as in tests) reads as online.
  const state = useNetworkState() as ReturnType<typeof useNetworkState> | undefined;
  return state?.isConnected === false || state?.isInternetReachable === false;
}
