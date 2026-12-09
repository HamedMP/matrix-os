const mockFetchComputers = jest.fn();

jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_a", getToken: async () => "session-token" }),
}));
jest.mock("@/lib/requests", () => ({
  mobileQueryKeys: { computers: (userId: string) => ["computers", userId] },
  fetchComputers: (...args: unknown[]) => mockFetchComputers(...args),
}));

import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react-native";

import { useComputers } from "../lib/queries/use-computers";
import { disposeTestQueryClient } from "./query-test-cleanup";

notifyManager.setNotifyFunction((notify) => {
  act(notify);
});

const list = (availability: "available" | "unavailable") => ({
  items: [{ handle: "alice", runtimeSlot: "owned-0a1b2c3d", label: "Home lab", availability, kind: "owned",
    gatewayPath: "/vm/alice?runtime=owned-0a1b2c3d", capabilities: [] }],
  selectedSlot: null, hasMore: false, limit: 20,
});

let client: QueryClient;
beforeEach(() => {
  jest.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, refetchOnWindowFocus: false } } });
});
afterEach(async () => {
  cleanup();
  await disposeTestQueryClient(client);
  jest.useRealTimers();
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

// Greptile (#3564): a server that comes online while Settings > Computers is open must become openable.
describe("useComputers", () => {
  it("refreshes while the list is shown, so an offline computer that comes online can be opened", async () => {
    mockFetchComputers.mockResolvedValueOnce(list("unavailable")).mockResolvedValue(list("available"));
    const { result } = renderHook(() => useComputers(), { wrapper });
    await waitFor(() => expect(result.current.data?.items[0]?.availability).toBe("unavailable"));

    await act(async () => { jest.advanceTimersByTime(30_000); });

    await waitFor(() => expect(result.current.data?.items[0]?.availability).toBe("available"));
    expect(mockFetchComputers).toHaveBeenCalledWith("session-token");
  });
});
