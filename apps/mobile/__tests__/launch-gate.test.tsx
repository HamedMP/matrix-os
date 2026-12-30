import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";

const mockAuth = { isLoaded: true, isSignedIn: true };
const mockAuthenticate = jest.fn<Promise<boolean>, []>();
const mockReload = jest.fn(async () => undefined);
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ ...mockAuth }) }));
jest.mock("@/lib/auth", () => ({ authenticateBiometric: () => mockAuthenticate() }));
jest.mock("expo", () => ({ ...jest.requireActual("expo"), reloadAppAsync: () => mockReload() }));

import { LaunchGate } from "../components/LaunchGate";

const app = () => (
  <LaunchGate>
    <Text>Chats</Text>
  </LaunchGate>
);
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  jest.useFakeTimers();
  mockAuth.isLoaded = true;
  mockAuth.isSignedIn = true;
  mockAuthenticate.mockReset().mockResolvedValue(true);
  mockReload.mockClear();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("waiting for the session", () => {
  beforeEach(() => { mockAuth.isLoaded = false; });

  it("holds the startup screen at first, then says Matrix can't be reached and starts the app again", async () => {
    render(app());
    await wait(10_000);
    expect(screen.getByTestId("startup-screen")).toBeTruthy();

    await wait(10_000);
    expect(screen.queryByTestId("startup-screen")).toBeNull();
    expect(screen.getByRole("header", { name: "Can’t reach Matrix" })).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Try again"));
    await wait(0);
    // Clerk loads once per start of the app's code, so only a new start asks again.
    expect(mockReload).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Chats")).toBeNull();
  });

  it("goes on by itself when the session arrives late", async () => {
    render(app());
    await wait(20_000);
    mockAuth.isLoaded = true;
    screen.rerender(app());
    await wait(0);

    expect(screen.getByText("Chats")).toBeTruthy();
  });

  it("offers to try again once more when the app could not start again", async () => {
    mockReload.mockRejectedValueOnce(new Error("no bridge"));
    render(app());
    await wait(20_000);
    fireEvent.press(screen.getByLabelText("Try again"));
    await wait(0);
    fireEvent.press(screen.getByLabelText("Try again"));
    await wait(0);

    expect(mockReload).toHaveBeenCalledTimes(2);
  });
});

describe("Face ID", () => {
  it("opens the app once the owner is recognised", async () => {
    render(app());
    await wait(0);
    expect(screen.getByText("Chats")).toBeTruthy();
  });

  it("never asks before anyone has signed in", async () => {
    mockAuth.isSignedIn = false;
    render(app());
    await wait(0);
    expect(screen.getByText("Chats")).toBeTruthy();
    expect(mockAuthenticate).not.toHaveBeenCalled();
  });

  it("offers Unlock after a cancelled prompt, and opens the app when it then succeeds", async () => {
    mockAuthenticate.mockResolvedValueOnce(false);
    render(app());
    await wait(0);

    expect(screen.queryByText("Chats")).toBeNull();
    expect(screen.queryByTestId("startup-screen")).toBeNull();
    expect(screen.getByRole("header", { name: "Matrix OS is locked" })).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Unlock"));
    await wait(0);
    expect(mockAuthenticate).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Chats")).toBeTruthy();
  });

  it("stays locked, with Unlock, when the check itself fails", async () => {
    mockAuthenticate.mockRejectedValue(new Error("keychain unavailable"));
    render(app());
    await wait(0);

    expect(screen.queryByText("Chats")).toBeNull();
    fireEvent.press(screen.getByLabelText("Unlock"));
    await wait(0);
    expect(screen.queryByText("Chats")).toBeNull();
    expect(screen.getByLabelText("Unlock")).toBeTruthy();
  });

  it("shows one prompt at a time", async () => {
    mockAuthenticate.mockResolvedValueOnce(false);
    render(app());
    await wait(0);
    mockAuthenticate.mockReturnValue(new Promise<boolean>(() => undefined));
    fireEvent.press(screen.getByLabelText("Unlock"));
    fireEvent.press(screen.getByLabelText("Unlock"));

    expect(mockAuthenticate).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("launch-unlock").props.accessibilityState?.busy).toBe(true);
  });
});
