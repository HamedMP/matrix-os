import { renderHook } from "@testing-library/react-native";

import { usePhoneOffline } from "../lib/use-phone-offline";

let mockState: unknown = undefined;
jest.mock("expo-network", () => ({ useNetworkState: () => mockState }));

describe("M2.12 phone network state", () => {
  it.each([
    ["no network", { isConnected: false, isInternetReachable: false }, true],
    ["a network without internet", { isConnected: true, isInternetReachable: false }, true],
    ["online", { isConnected: true, isInternetReachable: true }, false],
    ["still reading (fields unknown)", { type: "UNKNOWN" }, false],
    ["no state at all", undefined, false],
  ])("reads %s", (_label, state, offline) => {
    mockState = state;
    const { result } = renderHook(() => usePhoneOffline());
    expect(result.current).toBe(offline);
  });
});
