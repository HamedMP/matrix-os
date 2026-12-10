const mockUseComputers = jest.fn();
const mockSetGateway = jest.fn();
const mockSaveSelectedHostedComputer = jest.fn();
const mockInvalidateQueries = jest.fn(() => Promise.resolve());
let mockGatewayUrl = "https://app.matrix-os.com/vm/alice";

jest.mock("@/lib/queries/use-computers", () => ({
  useComputers: () => mockUseComputers(),
}));
jest.mock("@/lib/storage", () => {
  const actual = jest.requireActual("@/lib/storage");
  return { ...actual, saveSelectedHostedComputer: (computer: unknown) => mockSaveSelectedHostedComputer(computer) };
});
jest.mock("@/app/_layout", () => ({
  useGateway: () => ({ gateway: { id: "g", url: mockGatewayUrl, name: "Main", addedAt: 0 }, setGateway: mockSetGateway }),
}));
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "user_alice" }) }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: mockInvalidateQueries }) }));

import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

import ComputersSettingsScreen from "../app/settings-detail/computers";

const main = {
  handle: "alice",
  runtimeSlot: "primary",
  label: "Main Computer",
  availability: "available" as const,
  kind: "customer" as const,
  gatewayPath: "/vm/alice",
  capabilities: [],
};
const homeLab = {
  ...main,
  runtimeSlot: "owned-0a1b2c3d",
  label: "Home lab",
  kind: "owned" as const,
  gatewayPath: "/vm/alice?runtime=owned-0a1b2c3d",
};
const garage = { ...homeLab, runtimeSlot: "owned-1b2c3d4e", label: "Garage", availability: "unavailable" as const,
  gatewayPath: "/vm/alice?runtime=owned-1b2c3d4e" };

describe("Computers settings (spec 2707 G3)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGatewayUrl = "https://app.matrix-os.com/vm/alice";
    mockUseComputers.mockReturnValue({
      data: { items: [main, homeLab, garage], selectedSlot: null, hasMore: false, limit: 20 },
      isPending: false,
      isError: false,
    });
  });

  it("lists owned computers by their names with their availability and marks the current one", () => {
    render(<ComputersSettingsScreen />);
    expect(screen.getByText("Main Computer")).toBeTruthy();
    expect(screen.getByText("Current · alice")).toBeTruthy();
    expect(screen.getByText("Home lab")).toBeTruthy();
    expect(screen.getByText("Available · alice")).toBeTruthy();
    expect(screen.getByText("Garage")).toBeTruthy();
    expect(screen.getByText("Offline · alice")).toBeTruthy();
  });

  it("opens an online owned computer by switching this phone to it", async () => {
    const saved = { id: "matrix-os-hosted:owned-0a1b2c3d:alice", url: "https://app.matrix-os.com/vm/alice?runtime=owned-0a1b2c3d", name: "Home lab", addedAt: 1 };
    mockSaveSelectedHostedComputer.mockResolvedValue(saved);
    render(<ComputersSettingsScreen />);

    fireEvent.press(screen.getByLabelText("Open Home lab"));

    await waitFor(() => expect(mockSetGateway).toHaveBeenCalledWith(saved));
    expect(mockSaveSelectedHostedComputer).toHaveBeenCalledWith(homeLab);
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["mobile", "computers", "active", "user_alice"] });
  });

  it("does not offer to open an offline or the current computer", () => {
    render(<ComputersSettingsScreen />);
    expect(screen.queryByLabelText("Open Garage")).toBeNull();
    expect(screen.queryByLabelText("Open Main Computer")).toBeNull();
  });

  it("keeps the current computer and says so when switching fails", async () => {
    mockSaveSelectedHostedComputer.mockRejectedValue(new Error("secure store unavailable"));
    jest.spyOn(console, "warn").mockImplementation(() => {});
    render(<ComputersSettingsScreen />);

    fireEvent.press(screen.getByLabelText("Open Home lab"));

    expect(await screen.findByText("Could not open this computer. Try again.")).toBeTruthy();
    expect(mockSetGateway).not.toHaveBeenCalled();
  });

  it("shows a safe message when the list cannot load", () => {
    mockUseComputers.mockReturnValue({ data: undefined, isPending: false, isError: true });
    render(<ComputersSettingsScreen />);
    expect(screen.getByText("Computers could not be loaded.")).toBeTruthy();
  });
});
