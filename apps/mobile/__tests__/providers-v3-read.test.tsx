import { screen } from "@testing-library/react-native";

import { disconnectedSnapshot } from "../../../tests/ui/chat-provider-settings-fixture";
import { renderSettings, settingsRoute } from "./fixtures/studio-settings";

const mockSnapshot = jest.fn(async () => ({
  harnesses: [
    { id: "codex", name: "Codex", account: "personal@example.com", status: "Ready", ready: true, paidThrough: "ChatGPT Pro", canSignIn: false },
    { id: "pi", name: "Pi", account: null, status: "Not signed in", ready: false, paidThrough: null, canSignIn: true },
  ],
}));

jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "alice", isSignedIn: true }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn() }) }));
jest.mock("@/lib/client", () => ({
  useMobileClient: () => ({ providers: { snapshot: mockSnapshot } }),
}));

it("uses the provider snapshot for harness status and names the source that pays", async () => {
  const Providers = settingsRoute("providers");
  renderSettings(<Providers />);

  expect(await screen.findByText("Paid through ChatGPT Pro")).toBeTruthy();
  expect(screen.getByText(/personal@example.com/)).toBeTruthy();
  expect(screen.getByText("Not signed in")).toBeTruthy();
  expect(screen.queryByText("Claude")).toBeNull();
  expect(mockSnapshot).toHaveBeenCalledTimes(1);
});

it("reads the V3 projection from the selected computer without an auth side request", async () => {
  const { createMobileMatrixClient, defaultMobileClientDeps } = jest.requireActual<typeof import("../lib/client")>("../lib/client");
  const deps = defaultMobileClientDeps(async () => null, () => ({
    id: "local",
    name: "Example computer",
    url: "https://computer.example",
    token: "Basic example",
    addedAt: 0,
  }));
  const client = createMobileMatrixClient(deps);
  const fetchSnapshot = jest.spyOn(global, "fetch").mockImplementation(async () =>
    new Response(JSON.stringify(disconnectedSnapshot()), { status: 200 }),
  );
  try {
    const result = await client.providers?.snapshot();
    // The desktop's harness status rule (@matrix-os/ui/provider-harness-status), not a phone-only wording.
    expect(result?.harnesses.map(({ status, ready }: { status: string; ready: boolean }) => [status, ready])).toEqual([["Not connected", false], ["Not connected", false]]);
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(new URL(String(fetchSnapshot.mock.calls[0]?.[0])).pathname).toBe("/api/ai/provider-settings");
  } finally {
    fetchSnapshot.mockRestore();
  }
});
