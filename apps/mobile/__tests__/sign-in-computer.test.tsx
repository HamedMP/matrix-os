import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockReplace = jest.fn();
const mockBack = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace, back: mockBack }),
}));

const mockSetGateway = jest.fn();
jest.mock("../app/_layout", () => ({
  useGateway: () => ({ setGateway: mockSetGateway }),
}));

const mockSaveBasicAuth = jest.fn();
jest.mock("@/lib/storage", () => ({
  getSelectedGatewayConnection: jest.fn(() => Promise.resolve({ url: "https://app.matrix-os.com" })),
  isHostedGatewayUrl: (url: string) => url === "https://app.matrix-os.com",
  normalizeGatewayUrl: (url: string) => {
    const trimmed = url.trim();
    if (!/^https?:\/\/\S+$/.test(trimmed)) throw new Error("Enter a valid Matrix OS URL.");
    return trimmed.replace(/\/+$/, "");
  },
  saveSelectedGatewayBasicAuth: (...args: unknown[]) => mockSaveBasicAuth(...args),
}));

import SignInComputerScreen from "../app/sign-in-computer";

function fill(address: string, password = "installer-pass") {
  fireEvent.changeText(screen.getByLabelText("Server address"), address);
  fireEvent.changeText(screen.getByLabelText("Password"), password);
}

describe("Connect to self-hosted Matrix", () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    mockSaveBasicAuth.mockImplementation((url: string) => Promise.resolve({ id: "custom", url, token: "Basic x" }));
  });

  afterEach(() => warn.mockRestore());

  it("asks for the server and the installer credentials", () => {
    render(<SignInComputerScreen />);

    expect(screen.getByRole("header", { name: "Connect to self-hosted Matrix" })).toBeTruthy();
    expect(screen.getByText("For Matrix running on your own server.")).toBeTruthy();
    expect(screen.getByLabelText("Server address").props).toMatchObject({
      placeholder: "https://matrix.example.com",
      keyboardType: "url",
      autoCapitalize: "none",
    });
    expect(screen.getByLabelText("Username").props.value).toBe("matrix");
    expect(screen.getByLabelText("Password").props).toMatchObject({ secureTextEntry: true, placeholder: "Installer password" });
    expect(screen.getByText("Use the installer credentials shown after setup.")).toBeTruthy();
  });

  it("does not start with the cloud address filled in", async () => {
    render(<SignInComputerScreen />);

    await waitFor(() => expect(screen.getByLabelText("Server address").props.value).toBe(""));
  });

  it("keeps Connect disabled until the address, username and password are in", () => {
    render(<SignInComputerScreen />);
    const connect = () => screen.getByLabelText("Connect").props.accessibilityState;

    expect(connect()).toMatchObject({ disabled: true });
    fill("https://matrix.example.com");
    expect(connect()).toMatchObject({ disabled: false });
    fireEvent.changeText(screen.getByLabelText("Username"), " ");
    expect(connect()).toMatchObject({ disabled: true });
  });

  it("connects and opens the app", async () => {
    render(<SignInComputerScreen />);
    fill("https://matrix.example.com/");

    fireEvent.press(screen.getByLabelText("Connect"));

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(drawer)"));
    expect(mockSaveBasicAuth).toHaveBeenCalledWith("https://matrix.example.com", "matrix", "installer-pass");
    expect(mockSetGateway).toHaveBeenCalledWith(expect.objectContaining({ url: "https://matrix.example.com" }));
  });

  it("says a malformed address is wrong under the address, without connecting", async () => {
    render(<SignInComputerScreen />);
    fill("matrix.example.com");

    fireEvent.press(screen.getByLabelText("Connect"));

    expect(await screen.findByText("Enter a valid Matrix OS URL.")).toBeTruthy();
    expect(mockSaveBasicAuth).not.toHaveBeenCalled();
  });

  it("points the cloud address back to the normal sign-in", async () => {
    render(<SignInComputerScreen />);
    fill("https://app.matrix-os.com");

    fireEvent.press(screen.getByLabelText("Connect"));

    expect(await screen.findByText("That’s Matrix OS Cloud. Go back and sign in instead.")).toBeTruthy();
    expect(mockSaveBasicAuth).not.toHaveBeenCalled();
  });

  it("shows a failed connection under the password and stays", async () => {
    mockSaveBasicAuth.mockImplementationOnce(() => Promise.reject(new Error("keychain unavailable")));
    render(<SignInComputerScreen />);
    fill("https://matrix.example.com");

    fireEvent.press(screen.getByLabelText("Connect"));

    expect(await screen.findByText("We couldn’t save this connection. Try again.")).toBeTruthy();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("goes back with the back button", () => {
    render(<SignInComputerScreen />);

    fireEvent.press(screen.getByLabelText("Back"));
    expect(mockBack).toHaveBeenCalled();
  });
});
