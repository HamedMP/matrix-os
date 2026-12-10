import { cleanup, fireEvent, render, screen, within } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { MobileFleetSnapshotSchema } from "@matrix-os/contracts/mobile";

import { FleetScreen } from "../../components/fleet/FleetScreen";
import { FeatureUnsupportedError } from "../../lib/client";

jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn() }) }));

const now = Date.now();
const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const FLEET = MobileFleetSnapshotSchema.parse({
  computers: [
    { computerId: "a:primary", name: "Main computer", state: "ok", cpuPct: 31, ramPct: 44, lastSeenAt: at(0), queuedCount: 0, saturatedSince: null },
    { computerId: "a:build", name: "build-server", state: "saturated", cpuPct: 98, ramPct: 94, lastSeenAt: at(0), queuedCount: 3, saturatedSince: at(-4) },
  ],
  accounts: [
    { accountId: "acc_claude", harness: "claude", label: "Claude · Max · personal", level: "critical", fiveHourPct: 92, weeklyPct: 71, resetsAt: at(48), weeklyResetsAt: null, agentCount: 3, runOutEstimate: null, observedAt: at(0), stale: false },
  ],
  creditMinor: null, creditLimitMinor: null, agents: [], limits: [], warning: true, observedAt: at(0),
});

function renderFleet(props: Partial<Parameters<typeof FleetScreen>[0]>) {
  const onMove = jest.fn();
  render(
    <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
      <FleetScreen computerLabel="Main computer" data={undefined} error={null} onMove={onMove} onRefresh={jest.fn()} {...props} />
    </SafeAreaInsetsContext.Provider>,
  );
  return onMove;
}

describe("Native Fleet (M17.2, Figma 3326:219827)", () => {
  afterEach(cleanup);

  it("lists computers and accounts and offers to move the agents on a low account", () => {
    const onMove = renderFleet({ data: FLEET });
    expect(screen.getByText("2 computers · 1 account")).toBeTruthy();
    expect(within(screen.getByTestId("fleet-computer-a:build")).getByText("CPU 98% · RAM 94% · 3 heavy jobs queued")).toBeTruthy();
    expect(within(screen.getByTestId("fleet-computer-a:build")).getByText("Saturated")).toBeTruthy();
    const account = screen.getByTestId("fleet-account-acc_claude");
    expect(within(account).getByText("92% used")).toBeTruthy();
    expect(within(account).getByText("92% · resets 48m")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Move 3 agents" }));
    expect(onMove).toHaveBeenCalled();
  });

  it("says to update Matrix when the computer has no fleet yet", () => {
    renderFleet({ error: new FeatureUnsupportedError() });
    expect(screen.getByText("Update Matrix on Main computer to see your fleet.")).toBeTruthy();
  });
});
