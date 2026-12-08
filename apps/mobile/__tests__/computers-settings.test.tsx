import { fireEvent, screen } from "@testing-library/react-native";

import { freeComputer, renderSettings, settingsRoute } from "./fixtures/studio-settings";

jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "alice" }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn() }) }));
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

it("offers Mac, SSH server and Matrix computer from Add", async () => {
  const Computers = settingsRoute("computers");
  renderSettings(<Computers />);

  fireEvent.press(await screen.findByRole("button", { name: "Add a computer" }));
  for (const name of ["Mac", "SSH server", "Matrix computer"]) {
    expect(screen.getByRole("button", { name })).toBeTruthy();
  }
});
