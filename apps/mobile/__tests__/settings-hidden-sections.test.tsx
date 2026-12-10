import type { ComponentType } from "react";
import { fireEvent, screen } from "@testing-library/react-native";

import { renderSettings, settingsRoute } from "./fixtures/studio-settings";

const mockPush = jest.fn();
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "alice" }), useUser: () => ({ user: null }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn(), push: mockPush }) }));
jest.mock("@/lib/client", () => ({
  useMobileClient: () => ({
    settings: { computers: { list: async () => ({ computers: [], selectedId: null }) }, appearance: { get: async () => ({ theme: "system", reduceMotion: false }) } },
    billing: { status: async () => null },
  }),
}));

it("opens Studio Settings from More", () => {
  const path = "../app/(studio)/(tabs)/more/index";
  let More: ComponentType;
  try {
    More = jest.requireActual(path).default;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "MODULE_NOT_FOUND") throw error;
    More = jest.requireActual("../app/(studio)/(tabs)/more").default;
  }
  // The More tab uses the real list and row, with only navigation intercepted.
  renderSettings(<More />);
  fireEvent.press(screen.getByTestId("more-settings"));
  expect(mockPush).toHaveBeenCalledWith("/(studio)/(tabs)/more/settings");
});

it("shows the native settings sections and omits the five hidden desktop sections", () => {
  const Settings = settingsRoute("index");
  renderSettings(<Settings />);

  for (const name of ["Computers", "Agents and providers", "Notifications", "Appearance", "Billing", "Account"]) {
    expect(screen.getByText(name)).toBeTruthy();
  }
  for (const name of ["Channels", "Skills", "Security", "Cron", "Plugins"]) {
    expect(screen.queryByText(name)).toBeNull();
  }
});
