import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import { Text } from "react-native";

import { InboxProvider, useInboxContext } from "../../lib/inbox/inbox-context";

const COMPUTER = { id: "a:primary", handle: "a", slot: "primary", label: "Main computer", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/a" };
const mockInbox = jest.fn();
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "owner" }) }));
jest.mock("../../lib/client", () => ({
  FeatureUnsupportedError: class FeatureUnsupportedError extends Error {},
  useMobileClient: () => ({
    computers: { list: async () => [COMPUTER] },
    computer: () => ({
      studio: { computerSummary: async () => ({ computerId: COMPUTER.id, running: 0, needsYou: 1, sessions: [], asOf: Date.now() }) },
      agents: { inbox: { list: mockInbox } },
    }),
  }),
}));

let probe: ReturnType<typeof useInboxContext> | null = null;
function Probe() {
  probe = useInboxContext();
  return <Text>{probe.isOffline(COMPUTER.id) ? "offline" : "online"}</Text>;
}

it("treats a computer whose Inbox refresh failed as unreachable, so cached approvals cannot be answered (Codex run 4 P1-5)", async () => {
  mockInbox.mockResolvedValueOnce({ items: [], nextCursor: null }).mockRejectedValue(new Error("unavailable"));
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={queries}><InboxProvider><Probe /></InboxProvider></QueryClientProvider>);
  expect(await screen.findByText("online")).toBeTruthy();
  await waitFor(() => expect(probe?.inbox.states[COMPUTER.id]?.kind).toBe("ok"));
  await act(async () => { await probe?.inbox.refresh(); });
  expect(await screen.findByText("offline")).toBeTruthy();
});
