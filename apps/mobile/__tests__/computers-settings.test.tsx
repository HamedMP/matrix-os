import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

import { freeComputer, renderSettings, settingsRoute } from "./fixtures/studio-settings";

jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "alice" }) }));
const mockPush = jest.fn();
const mockNavigate = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn(), push: mockPush, navigate: mockNavigate }) }));
jest.mock("@/lib/client", () => {
  const { freeComputer: computer } = jest.requireActual<typeof import("./fixtures/studio-settings")>("./fixtures/studio-settings");
  return {
    useMobileClient: () => ({
      settings: {
        computers: {
          list: async () => ({
            selectedId: computer.id,
            computers: [computer, { id: "alice:ssh", label: "Build server", kind: "owned", state: "retrying", retryCount: 3 }],
          }),
        },
      },
    }),
  };
});

it("distinguishes sleep from offline and shows the reported retry attempt", async () => {
  const Computers = settingsRoute("computers");
  renderSettings(<Computers />);

  expect(await screen.findByText("Asleep")).toBeTruthy();
  expect(screen.queryByText("Offline")).toBeNull();
  expect(screen.getByText("Retry 3")).toBeTruthy();
});

it("opens Studio filtered to the tapped computer", async () => {
  const Computers = settingsRoute("computers");
  renderSettings(<Computers />);

  fireEvent.press(await screen.findByRole("button", { name: "Open Build server in Studio, Retry 3" }));
  expect(mockNavigate).toHaveBeenCalledWith({ pathname: "/(studio)/(tabs)/studio", params: { selectComputer: "alice:ssh" } });
});

it("offers Mac, SSH server and Matrix computer from Add", async () => {
  const Computers = settingsRoute("computers");
  renderSettings(<Computers />);

  fireEvent.press(await screen.findByRole("button", { name: "Add a computer" }));
  for (const name of ["Mac", "SSH server", "Matrix computer"]) {
    expect(screen.getByRole("button", { name })).toBeTruthy();
  }
});

it("pairs any computer with its code from Add (M19.1)", async () => {
  const Computers = settingsRoute("computers");
  renderSettings(<Computers />);

  fireEvent.press(await screen.findByRole("button", { name: "Add a computer" }));
  // @expo/ui hosts the sheet under a pointerEvents="none" wrapper, so the test library refuses presses
  // inside it; call the row's own onPress (the real sheet → screen → router wiring).
  const row = screen.UNSAFE_getByProps({ accessibilityLabel: "Pair with a code", accessibilityRole: "button" });
  act(() => { (row.props.onPress as () => void)(); });
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/(studio)/(tabs)/more/settings/pair"));
});
