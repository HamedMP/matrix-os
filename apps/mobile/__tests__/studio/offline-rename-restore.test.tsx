import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { createOfflineActionQueue } from "../../lib/studio/offline-action-queue";

jest.mock("../../lib/client", () => ({
  ...jest.requireActual("../../lib/client"),
  useMobileClient: () => ({ computer: () => ({ sessions: { rename: jest.fn() } }) }),
}));

import { useSessionActions } from "../../lib/studio/use-session-actions";

describe("names saved on the phone survive a restart (Greptile #4131)", () => {
  it("shows a queued rename again when the app starts offline", async () => {
    const queue = createOfflineActionQueue({ storage: AsyncStorage, ownerId: "user_r", newId: () => "00000000-0000-4000-8000-000000000001" });
    await queue.enqueue({ kind: "rename", computerId: "a:primary", sessionId: "w:t", name: "build", baseRevision: 3 });
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useSessionActions("user_r", { isOffline: () => true }), { wrapper });
    await waitFor(() => expect(result.current.renames).toEqual({ "a:primary/w:t": "build" }));
    queryClient.clear();
  });

  it("never shows one self-hosted gateway's pending name on another (Greptile #4131)", async () => {
    const queue = createOfflineActionQueue({ storage: AsyncStorage, ownerId: "self-hosted:https://a.example", newId: () => "00000000-0000-4000-8000-000000000002" });
    await queue.enqueue({ kind: "rename", computerId: "self:primary", sessionId: "w:t", name: "only-on-a", baseRevision: 1 });
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result, rerender } = renderHook(({ scope }: { scope: string }) => useSessionActions(null, { storageScope: scope, isOffline: () => true }), {
      wrapper,
      initialProps: { scope: "self-hosted:https://a.example" },
    });
    await waitFor(() => expect(result.current.renames).toEqual({ "self:primary/w:t": "only-on-a" }));
    rerender({ scope: "self-hosted:https://b.example" });
    await waitFor(() => expect(result.current.renames).toEqual({}));
    // Back on A, its pending name shows again.
    rerender({ scope: "self-hosted:https://a.example" });
    expect(result.current.renames).toEqual({ "self:primary/w:t": "only-on-a" });
    queryClient.clear();
  });
});
