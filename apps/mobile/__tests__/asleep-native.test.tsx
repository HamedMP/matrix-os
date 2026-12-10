import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { freeComputer, renderSettings, settingsRoute } from "./fixtures/studio-settings";

const mockWake = jest.fn(async () => undefined);
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "alice" }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn() }) }));
jest.mock("@/lib/client", () => {
  const { freeComputer: computer } = jest.requireActual<typeof import("./fixtures/studio-settings")>("./fixtures/studio-settings");
  return {
    useMobileClient: () => ({
      settings: { computers: { list: async () => ({ computers: [computer], selectedId: computer.id }), wake: mockWake } },
    }),
  };
});

it("offers Wake and a read-only Free plan for an asleep computer", async () => {
  const Computers = settingsRoute("computers");
  renderSettings(<Computers />);

  const wake = await screen.findByRole("button", { name: "Wake" });
  expect(screen.getByText("Free plan")).toBeTruthy();
  expect(screen.queryByText(/upgrade|always on/i)).toBeNull();
  expect(screen.queryByRole("button", { name: /upgrade/i })).toBeNull();
  fireEvent.press(wake);
  await waitFor(() => expect(mockWake).toHaveBeenCalledWith(freeComputer.id));
});
