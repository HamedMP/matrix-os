import React, { type ReactNode } from "react";
import { AppState } from "react-native";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";

import { useActiveGateway } from "../lib/queries/use-active-gateway";
import { useNativeRoutineMessages } from "../components/agents/schedules/use-routine-messages";
import { mockClerkAuth } from "./clerk-auth-test-utils";
import { disposeTestQueryClient } from "./query-test-cleanup";

const mockAuth = { isLoaded: true, isSignedIn: true, userId: "owner-a", getToken: jest.fn(async (): Promise<string | null> => "fixture-token") };
const mockList = jest.fn(async () => ({ items: [], pending: [], nextCursor: null }));
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => mockClerkAuth(mockAuth) }));
jest.mock("expo-router", () => ({ useIsFocused: () => true }));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
jest.mock("@/lib/requests", () => ({
  mobileQueryKeys: jest.requireActual("@/lib/requests/query-keys").mobileQueryKeys,
  fetchActiveComputer: async () => ({ handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice", label: "Alice" }),
}));
// Like the real factory, every call builds a new client.
jest.mock("@/lib/requests/routines", () => ({
  createNativeRoutineClient: () => ({ list: mockList, detail: jest.fn(), control: jest.fn(), review: jest.fn() }),
}));

notifyManager.setNotifyFunction((notify) => {
  act(notify);
});

const originalAppState = AppState.currentState;
const clients: QueryClient[] = [];
function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => { AppState.currentState = "active"; });
afterEach(async () => {
  AppState.currentState = originalAppState;
  mockAuth.getToken.mockReset().mockResolvedValue("fixture-token");
  mockList.mockClear();
  await Promise.all(clients.splice(0).map(disposeTestQueryClient));
});

it("keeps one session function while the computer stays, though Clerk returns a new getToken every render", async () => {
  const { result, rerender } = renderHook(() => useActiveGateway(), { wrapper });
  await waitFor(() => expect(result.current.gatewayUrl).toBe("https://app.matrix-os.com/vm/alice"));
  const session = result.current.session;
  rerender({});
  rerender({});
  expect(result.current.session).toBe(session);

  mockAuth.getToken.mockResolvedValueOnce("fixture-token-2");
  await expect(session()).resolves.toMatchObject({ token: "fixture-token-2", gatewayUrl: "https://app.matrix-os.com/vm/alice" });
});

it("reads an agent Chat's schedules once instead of starting over after every render", async () => {
  renderHook(() => useNativeRoutineMessages("chat_saved", true), { wrapper });
  await waitFor(() => expect(mockList).toHaveBeenCalled());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
  // One page each of active and archived schedules.
  expect(mockList).toHaveBeenCalledTimes(2);
});
