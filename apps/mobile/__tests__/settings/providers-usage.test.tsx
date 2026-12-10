import { cleanup, render, screen, within } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));
jest.mock("@/lib/studio/settings-queries", () => ({
  useProviderHarnesses: () => ({
    isError: false,
    refetch: jest.fn(),
    data: {
      harnesses: [],
      usage: [{ id: "acc_1", account: "ChatGPT Pro", harness: "Codex", primary: "82% left", secondary: "Resets Dec 11, 2026", stale: false, usedPct: 18 }],
    },
  }),
}));
jest.mock("@/lib/fleet/use-home-fleet", () => ({ useHomeFleet: () => ({ home: null, snapshot: null }) }));

import ProvidersSettingsScreen from "../../app/(studio)/(tabs)/more/settings/providers";

describe("Native Usage under Agents and providers (same V3 data as the desktop Accounts page)", () => {
  afterEach(cleanup);

  it("lists every account's usage with the desktop's wording and a used meter", () => {
    render(
      <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
        <ProvidersSettingsScreen />
      </SafeAreaInsetsContext.Provider>,
    );
    expect(screen.getByText("Usage")).toBeTruthy();
    const row = screen.getByTestId("usage-acc_1");
    expect(within(row).getByText("ChatGPT Pro")).toBeTruthy();
    expect(within(row).getByText("82% left")).toBeTruthy();
    expect(within(row).getByText("Codex · Resets Dec 11, 2026")).toBeTruthy();
    expect(within(row).getByRole("progressbar").props.accessibilityValue).toEqual({ min: 0, max: 100, now: 18 });
  });
});
