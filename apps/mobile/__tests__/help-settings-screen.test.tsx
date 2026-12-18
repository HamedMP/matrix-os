const mockPush = jest.fn();

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
}));

import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import * as Clipboard from "expo-clipboard";
import { Alert, Linking } from "react-native";

import HelpSettingsScreen from "../app/settings-detail/help";
import SupportSettingsScreen from "../app/settings-detail/support";

describe("native mobile help settings", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    ["Open privacy policy", "https://matrix-os.com/privacy"],
    ["Open terms of service", "https://matrix-os.com/terms"],
    ["Open docs", "https://matrix-os.com/docs"],
  ])("%s opens %s", (label, url) => {
    const openUrl = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    render(<HelpSettingsScreen />);

    fireEvent.press(screen.getByLabelText(label));

    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith(url);
  });

  it("keeps contact support inside the settings stack", () => {
    render(<HelpSettingsScreen />);

    fireEvent.press(screen.getByLabelText("Open Contact support"));

    expect(mockPush).toHaveBeenCalledWith("/settings-detail/support");
  });
});

describe("native mobile contact support", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    ["Email support", "mailto:support@matrix-os.com"],
    ["Join Discord", "https://discord.gg/cSBBQWtPwV"],
  ])("%s opens %s", async (label, url) => {
    const openUrl = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    render(<SupportSettingsScreen />);

    fireEvent.press(screen.getByLabelText(label));

    await waitFor(() => expect(openUrl).toHaveBeenCalledWith(url));
    expect(alert).not.toHaveBeenCalled();
  });

  it("shows the support address to copy when no mail app can open the email link", async () => {
    jest.spyOn(Linking, "openURL").mockRejectedValue(new Error("Unable to open URL: mailto:support@matrix-os.com"));
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    render(<SupportSettingsScreen />);

    fireEvent.press(screen.getByLabelText("Email support"));

    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(alert).toHaveBeenCalledWith("Contact support", "Email us at support@matrix-os.com.", expect.any(Array));
    expect(warn).toHaveBeenCalledWith("[mobile] link did not open", "Error");

    const buttons = alert.mock.calls[0][2] ?? [];
    expect(buttons.map((button) => button.text)).toEqual(["OK", "Copy address"]);
    buttons.find((button) => button.text === "Copy address")?.onPress?.();
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith("support@matrix-os.com");
  });
});
