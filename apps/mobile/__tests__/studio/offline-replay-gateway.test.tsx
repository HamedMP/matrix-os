import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { createOfflineActionQueue } from "../../lib/studio/offline-action-queue";

// The phone's gateway: it switches from A to B in the middle of a replay.
let mockCurrentGateway = "https://a.example";
const mockRename = jest.fn(async (_session: unknown, _name: string, options?: { gateway?: string }) => {
  const { GatewayChangedError } = jest.requireActual("../../lib/client");
  if (options?.gateway !== undefined && options.gateway !== mockCurrentGateway) throw new GatewayChangedError();
  // The first edit lands on A; then the phone switches to B.
  mockCurrentGateway = "https://b.example";
});
jest.mock("../../lib/client", () => ({
  ...jest.requireActual("../../lib/client"),
  useMobileClient: () => ({ computer: () => ({ sessions: { rename: mockRename } }) }),
}));

import { useSessionActions } from "../../lib/studio/use-session-actions";

const SCOPE = "self-hosted:https://a.example";

describe("an offline replay stays on the gateway it was queued on (Codex run 3 P1-2)", () => {
  it("keeps the rest of gateway A's edits queued when the phone switches to gateway B mid-replay", async () => {
    let id = 0;
    const queue = createOfflineActionQueue({ storage: AsyncStorage, ownerId: SCOPE, newId: () => `00000000-0000-4000-8000-00000000000${++id}` });
    await queue.enqueue({ kind: "rename", computerId: "self:primary", sessionId: "w:t1", name: "first", baseRevision: 1 });
    await queue.enqueue({ kind: "rename", computerId: "self:primary", sessionId: "w:t2", name: "second", baseRevision: 1 });
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useSessionActions(null, { storageScope: SCOPE, isOffline: () => false }), { wrapper });
    await act(async () => { await result.current.replayOffline(); });
    expect(mockRename).toHaveBeenCalledTimes(2);
    expect(mockRename.mock.calls.map((call) => call[2])).toEqual([{ gateway: "https://a.example" }, { gateway: "https://a.example" }]);
    // The second edit was never sent to B; it waits in A's queue for A.
    const reread = createOfflineActionQueue({ storage: AsyncStorage, ownerId: SCOPE, newId: () => "00000000-0000-4000-8000-000000000009" });
    const left = await reread.list();
    expect(left.map((entry) => entry.action.kind === "rename" && entry.action.name)).toEqual(["second"]);
    queryClient.clear();
  });
});
