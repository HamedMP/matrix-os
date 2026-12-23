const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockSignOut = jest.fn(() => Promise.resolve());

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}));

jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ signOut: mockSignOut }),
}));

jest.mock("@/lib/terminal-scrollback", () => ({
  clearAllScrollback: jest.fn(),
}));

jest.mock("@/lib/analytics", () => ({
  resetAnalytics: jest.fn(),
}));

import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Alert } from "react-native";

import SettingsScreen from "../app/(drawer)/(tabs)/settings";

const clients: QueryClient[] = [];

/** The hub reads App Store billing for its grace banner, so it renders inside a query client as in the app. */
function renderSettings() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
  render(<QueryClientProvider client={client}><SettingsScreen /></QueryClientProvider>);
}

describe("drawer settings hub", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    for (const client of clients.splice(0)) client.clear();
  });

  it.each([
    ["System", "/settings-detail/system"],
    ["Computers", "/settings-detail/computers"],
    ["Account", "/settings-detail/account"],
    ["App settings", "/settings-detail/app-settings"],
    ["Connect Apps", "/settings-detail/connect-apps"],
    ["Billing", "/settings-detail/billing"],
    ["Help", "/settings-detail/help"],
  ])("opens %s in the settings modal stack", (label, route) => {
    renderSettings();

    fireEvent.press(screen.getByLabelText(`Open ${label}`));

    expect(mockPush).toHaveBeenCalledWith(route);
  });

  it("lists Connect Apps with the desktop's Settings sections, before Billing", () => {
    renderSettings();

    expect(screen.getAllByLabelText(/^(Open .+|Sign out)$/).map((row) => row.props.accessibilityLabel)).toEqual([
      "Open System",
      "Open Computers",
      "Open Account",
      "Open App settings",
      "Open Connect Apps",
      "Open Billing",
      "Open Help",
      "Sign out",
    ]);
    expect(screen.getByText("Accounts and tools Matrix can use")).toBeTruthy();
  });

  it("says where the privacy policy lives so it is findable from the hub", () => {
    renderSettings();

    expect(screen.getByText("Docs, support, privacy, and terms")).toBeTruthy();
  });

  it("confirms before signing out", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    renderSettings();

    fireEvent.press(screen.getByLabelText("Sign out"));

    expect(alert).toHaveBeenCalledWith(
      "Sign out?",
      expect.any(String),
      expect.any(Array),
    );
    expect(mockSignOut).not.toHaveBeenCalled();
    const confirm = alert.mock.calls[0][2]?.find((button) => button.style === "destructive");
    expect(confirm).toBeDefined();
    confirm?.onPress?.();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/sign-in"));
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    alert.mockRestore();
  });
});
