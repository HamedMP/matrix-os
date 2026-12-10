const mockAuthenticate = jest.fn();
jest.mock("expo-local-authentication", () => ({ authenticateAsync: (options: unknown) => mockAuthenticate(options) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn() }) }));
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { MobileBrowserRunSchema } from "@matrix-os/contracts/mobile";

import { BrowserRunScreen } from "../../components/fleet/BrowserRunScreen";

const RUN = MobileBrowserRunSchema.parse({
  runId: "run_1", computerId: "a:primary", computerName: "Main computer", actorLabel: "codex", windowId: "w_1",
  state: "waiting_approval", phase: "paused", title: "Book the cheapest fare", url: null, lastStep: "Filled passenger details", stepCount: 14,
  queue: null, reason: null, result: null, revision: 3, startedAt: "2026-12-09T12:00:00.000Z", endedAt: null,
  approval: { approvalId: "ba_1", riskClass: "purchase", title: "codex wants to buy a ticket", why: null, origin: "united.com", amountMinor: 41_230, currency: "USD", expiresAt: "2026-12-09T12:10:00.000Z", page: "Checkout", fields: [{ label: "Card", value: null }] },
});

function renderRun(onDecide = jest.fn(async () => undefined), onControl = jest.fn(async () => undefined)) {
  render(
    <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
      <BrowserRunScreen run={RUN} steps={[{ seq: 1, verb: "Opened", targetLabel: "united.com", state: "done" }]} error={null} onDecide={onDecide} onControl={onControl} />
    </SafeAreaInsetsContext.Provider>,
  );
  return { onDecide, onControl };
}

describe("Native browser run (M16.1 3287:213395, M16.2 3288:213497, M16.3 3287:213493)", () => {
  beforeEach(() => mockAuthenticate.mockReset().mockResolvedValue({ success: true }));
  afterEach(cleanup);

  it("shows the risky step and allows it once after Face ID", async () => {
    const { onDecide } = renderRun();
    expect(screen.getByText("codex wants to buy a ticket")).toBeTruthy();
    expect(screen.getByText("$412.30")).toBeTruthy();
    expect(screen.getByText("Card: hidden")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow in this chat" })).toBeNull();
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Allow once" })); });
    expect(mockAuthenticate).toHaveBeenCalled();
    expect(onDecide).toHaveBeenCalledWith("allow_once");
    expect(screen.getByText("Opened united.com")).toBeTruthy();
  });

  it("never allows without Face ID; Not now and Take control need none", async () => {
    mockAuthenticate.mockResolvedValue({ success: false });
    const { onDecide, onControl } = renderRun();
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Allow once" })); });
    expect(onDecide).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Not now" })); });
    expect(onDecide).toHaveBeenCalledWith("not_now");
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Take control" })); });
    expect(onControl).toHaveBeenCalledWith("takeControl");
  });
});
