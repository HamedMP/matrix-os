import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import type { RabbitRow } from "@matrix-os/contracts/mobile";

import { RabbitsScreen } from "../../components/rabbits/RabbitsScreen";
import type { RabbitsState } from "../../lib/rabbits/use-rabbits";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));

const row = (over: Partial<RabbitRow> = {}): RabbitRow => ({
  id: "rb_1", computerId: "alice:primary", name: "Pixel", career: "Designer", state: "working", stateWord: "Working",
  where: "Main computer", today: "$0.42 today", blockingNeed: null, revision: 1, asOf: 0, spendMicroUsd: 420_000, ...over,
});

function renderScreen(data: Partial<RabbitsState>) {
  const value: RabbitsState = { rows: [], loading: false, unreachable: [], unsupported: [], refresh: jest.fn(async () => undefined), ...data };
  return render(
    <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
      <RabbitsScreen data={value} />
    </SafeAreaInsetsContext.Provider>,
  );
}

describe("Rabbits tab (M6.1, M6.6)", () => {
  afterEach(cleanup);

  it("lists rabbits with role, where they live, today's cost and a status word", async () => {
    renderScreen({ rows: [row(), row({ id: "rb_2", name: "Medic", state: "needs_you", stateWord: "Needs you", career: "Fixer" })] });
    await act(async () => undefined);
    expect(screen.getByLabelText("Pixel, Designer, Working, Main computer, $0.42 today")).toBeTruthy();
    fireEvent.press(screen.getByTestId("rabbit-row-alice:primary/rb_2"));
    expect(mockPush).toHaveBeenCalledWith("/rabbit/alice%3Aprimary/rb_2");
  });

  it("explains a rabbit when there are none, but never claims none when a computer did not answer", async () => {
    renderScreen({ rows: [] });
    await act(async () => undefined);
    expect(screen.getByTestId("rabbits-empty")).toBeTruthy();
    cleanup();
    renderScreen({ rows: [], unreachable: ["This computer"] });
    await act(async () => undefined);
    expect(screen.queryByTestId("rabbits-empty")).toBeNull();
    expect(screen.getByText("Can't reach This computer.")).toBeTruthy();
  });

  it("lays rabbits out as M6.1 cards with spend, role and the gallery summary (Figma 3224:6901)", async () => {
    renderScreen({ rows: [row(), row({ id: "rb_2", name: "Medic", state: "needs_you", stateWord: "Needs you", career: "Fixer", spendMicroUsd: 2_100_000 })] });
    await act(async () => undefined);
    expect(screen.getByText("2 rabbits · 1 working · 1 needs you · $2.52 today")).toBeTruthy();
    expect(screen.getByText("Your rabbits · 2")).toBeTruthy();
    expect(screen.getByText("$0.42")).toBeTruthy();
    expect(screen.getByText("Designer · Main computer")).toBeTruthy();
    expect(screen.getByText("Needs you")).toBeTruthy();
  });

  it("explains rabbits in the empty state the way M6.6 does", async () => {
    renderScreen({ rows: [] });
    await act(async () => undefined);
    expect(screen.getByText("Hatch your first rabbit")).toBeTruthy();
    expect(screen.getByText(/Hatch an agent that works in the background/)).toBeTruthy();
  });

  it("names a computer whose Matrix has no rabbits yet", async () => {
    renderScreen({ rows: [], unsupported: ["Main computer"] });
    await act(async () => undefined);
    expect(screen.getByTestId("rabbits-unsupported")).toBeTruthy();
    expect(screen.queryByTestId("rabbits-empty")).toBeNull();
  });
});
