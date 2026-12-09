import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

import { renderSettings } from "../fixtures/studio-settings";

const LOOKUP = {
  userCode: "K7M4-P9Q2", hostname: "old-thinkpad", os: "Ubuntu 24.04", arch: "x86_64", cpus: 4, ramGb: 8, diskFreeGb: 142,
  nonRoot: true, footprint: "lightweight" as const, transport: "tailscale" as const, endpointHint: "100.88.14.9", fingerprint: "SHA256:9f8a…4c21",
  requesterPrefix: "82.114.22.0/24", requestedAt: "2026-12-08T19:00:00.000Z", expiresAt: "2026-12-08T19:15:00.000Z",
};

const mockLookup = jest.fn();
const mockDecide = jest.fn();
const mockAuthenticate = jest.fn();
let mockScanned: string | null = null;

jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "alice", getToken: async () => "clerk" }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn() }) }));
jest.mock("expo-local-authentication", () => ({ authenticateAsync: (options: unknown) => mockAuthenticate(options) }));
jest.mock("expo-camera", () => {
  const { Pressable, Text } = jest.requireActual("react-native");
  return {
    useCameraPermissions: () => [{ granted: true }, jest.fn(async () => ({ granted: true }))],
    CameraView: ({ onBarcodeScanned }: { onBarcodeScanned?: (scan: { data: string }) => void }) => (
      <Pressable accessibilityRole="button" accessibilityLabel="Fake scan" onPress={() => onBarcodeScanned?.({ data: mockScanned ?? "" })}>
        <Text>camera</Text>
      </Pressable>
    ),
  };
});
jest.mock("@/lib/pairing-client", () => {
  class PairingCodeNotFoundError extends Error {}
  class PairingNetworkModeMismatchError extends Error {}
  return {
    PairingCodeNotFoundError,
    PairingNetworkModeMismatchError,
    lookupEnrollment: (code: string, token: unknown) => mockLookup(code, token),
    decideEnrollment: (decision: string, body: unknown, token: unknown) => mockDecide(decision, body, token),
  };
});

import PairComputerScreen from "../../app/(studio)/(tabs)/more/settings/pair";

beforeEach(() => {
  mockLookup.mockReset().mockResolvedValue(LOOKUP);
  mockDecide.mockReset().mockResolvedValue(undefined);
  mockAuthenticate.mockReset().mockResolvedValue({ success: true });
  mockScanned = null;
});

async function enterCode(code: string) {
  renderSettings(<PairComputerScreen />);
  fireEvent.changeText(screen.getByLabelText("Pairing code"), code);
  await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Continue" })); });
}

describe("Native M19 Pair a computer (spec 2798, Figma 3383:236649)", () => {
  it("enters the code, shows what to check, and approves after Face ID (M19.1 → M19.2)", async () => {
    await enterCode("k7m4 p9q2");
    expect(mockLookup).toHaveBeenCalledWith("K7M4P9Q2", expect.anything());
    expect(await screen.findByText("Pair old-thinkpad?")).toBeTruthy();
    expect(screen.getByText("Ubuntu 24.04 · x86_64 · non-root")).toBeTruthy();
    expect(screen.getByText("SHA256:9f8a…4c21")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Approve" })); });
    expect(mockAuthenticate).toHaveBeenCalledWith(expect.objectContaining({ promptMessage: "Approve old-thinkpad" }));
    expect(mockDecide).toHaveBeenCalledWith("approve", { userCode: "K7M4P9Q2" }, expect.anything());
    expect(await screen.findByText("old-thinkpad is approved")).toBeTruthy();
  });

  it("never approves when Face ID or the passcode is cancelled", async () => {
    mockAuthenticate.mockResolvedValue({ success: false, error: "user_cancel" });
    await enterCode("K7M4P9Q2");
    await screen.findByText("Pair old-thinkpad?");
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Approve" })); });
    expect(mockDecide).not.toHaveBeenCalled();
    expect(screen.getByText("Approving needs Face ID or your passcode.")).toBeTruthy();
  });

  it("Deny refuses the computer without asking for Face ID", async () => {
    await enterCode("K7M4P9Q2");
    await screen.findByText("Pair old-thinkpad?");
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Deny" })); });
    expect(mockAuthenticate).not.toHaveBeenCalled();
    expect(mockDecide).toHaveBeenCalledWith("deny", { userCode: "K7M4P9Q2" }, expect.anything());
    expect(await screen.findByText("old-thinkpad was not paired")).toBeTruthy();
  });

  it("reads a Matrix pairing QR, and refuses any other QR", async () => {
    renderSettings(<PairComputerScreen />);
    fireEvent.press(screen.getByRole("button", { name: "Scan QR from matrix join --qr" }));
    mockScanned = "https://evil.example/pair?code=K7M4-P9Q2";
    fireEvent.press(screen.getByRole("button", { name: "Fake scan" }));
    expect(await screen.findByText("This QR code isn't a Matrix pairing code.")).toBeTruthy();
    expect(mockLookup).not.toHaveBeenCalled();
    mockScanned = "https://app.matrix-os.com/pair?code=K7M4-P9Q2&s=opaque";
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Fake scan" })); });
    await waitFor(() => expect(mockLookup).toHaveBeenCalledWith("K7M4P9Q2", expect.anything()));
  });

  it("says when the code is unknown or expired", async () => {
    const { PairingCodeNotFoundError } = jest.requireMock("@/lib/pairing-client");
    mockLookup.mockRejectedValue(new PairingCodeNotFoundError());
    await enterCode("K7M4P9Q2");
    expect(await screen.findByText("Couldn't find that code. Check it on the computer and try again.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("keeps Continue off until the code is 8 letters or digits", () => {
    renderSettings(<PairComputerScreen />);
    fireEvent.changeText(screen.getByLabelText("Pairing code"), "K7M4-P9");
    expect(screen.getByRole("button", { name: "Continue" }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  it("a managed-network request needs the unchecked consent before Approve, and sends networkMode with it", async () => {
    mockLookup.mockResolvedValue({ ...LOOKUP, networkMode: "matrix_headscale" });
    await enterCode("K7M4P9Q2");
    const consent = await screen.findByRole("checkbox", { name: "Connect this computer to your Matrix network so it can reach your other computers." });
    expect(consent.props.accessibilityState).toMatchObject({ checked: false });
    expect(screen.getByRole("button", { name: "Approve" }).props.accessibilityState).toMatchObject({ disabled: true });
    fireEvent.press(consent);
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Approve" })); });
    expect(mockDecide).toHaveBeenCalledWith("approve", { userCode: "K7M4P9Q2", networkMode: "matrix_headscale" }, expect.anything());
  });

  it("an ordinary request shows no consent; a network mode mismatch keeps the review open", async () => {
    const { PairingNetworkModeMismatchError } = jest.requireMock("@/lib/pairing-client") as { PairingNetworkModeMismatchError: new () => Error };
    mockDecide.mockRejectedValueOnce(new PairingNetworkModeMismatchError());
    await enterCode("K7M4P9Q2");
    await screen.findByText("Pair old-thinkpad?");
    expect(screen.queryByRole("checkbox")).toBeNull();
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Approve" })); });
    expect(await screen.findByText("This request changed on the computer. Check the code again.")).toBeTruthy();
    expect(screen.getByText("Pair old-thinkpad?")).toBeTruthy();
  });

  it("an optional Matrix network offer approves unticked as own Tailscale (WS-15 c147f79c6d)", async () => {
    mockLookup.mockResolvedValue({ ...LOOKUP, networkMode: "matrix_headscale", networkModeRequired: false });
    await enterCode("K7M4P9Q2");
    expect(await screen.findByText("Leave this off to keep it on your own Tailscale.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve" }).props.accessibilityState).toMatchObject({ disabled: false });
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Approve" })); });
    expect(mockDecide).toHaveBeenCalledWith("approve", { userCode: "K7M4P9Q2" }, expect.anything());
  });
});
