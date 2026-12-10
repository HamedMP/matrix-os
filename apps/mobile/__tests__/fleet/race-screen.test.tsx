jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn() }) }));
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { MobileRaceSchema } from "@matrix-os/contracts/mobile";

import { RaceScreen } from "../../components/fleet/RaceScreen";
import { parseRaceParams, raceHref } from "../../lib/inbox/routes";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
function entry(id: string, harness: string, model: string, state: string, metrics: Record<string, number | null> = {}) {
  return { id, harness, model, state, metrics: { timeMs: null, costUsd: null, testsPassed: null, testsTotal: null, additions: null, deletions: null, ...metrics } };
}
const RACE = MobileRaceSchema.parse({
  id: "33333333-3333-4333-8333-333333333333", task: "Fix flaky reconnect", state: "finished", winnerEntryId: null, revision: 5,
  entries: [
    entry(A, "claude", "Opus 5", "done", { testsPassed: 214, testsTotal: 214, additions: 42, deletions: 7, timeMs: 360_000, costUsd: 0.84 }),
    entry(B, "pi", "Sonnet", "failed", { timeMs: 600_000 }),
  ],
});

function renderRace(race = RACE, onPick = jest.fn(async () => undefined)) {
  render(
    <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
      <RaceScreen race={race} error={null} onPick={onPick} />
    </SafeAreaInsetsContext.Provider>,
  );
  return onPick;
}

afterEach(cleanup);

describe("M4.7 Pick a winner on Native", () => {
  it("ranks the runs and picks a run whose tests all passed", async () => {
    const onPick = renderRace();
    expect(screen.getByText("1 of 2 runs finished. Ranked by tests, then diff size.")).toBeTruthy();
    expect(screen.getByText("Run A · Claude · Opus 5")).toBeTruthy();
    expect(screen.getByText("Can't win")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Pick Run A" })); });
    expect(onPick).toHaveBeenCalledWith(A);
    expect(screen.queryByRole("button", { name: "Pick Run B" })).toBeNull();
  });

  it("M4.8: says Pick waits for a finished run", () => {
    renderRace(MobileRaceSchema.parse({ ...RACE, state: "running", entries: RACE.entries.map((item) => ({ ...item, state: "running" })) }));
    expect(screen.getByRole("button", { name: "Pick a winner · waiting for a finished run" }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  it("says when the pick was refused", async () => {
    renderRace(RACE, jest.fn(async () => { throw new Error("409"); }));
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Pick Run A" })); });
    expect(screen.getByText("Couldn't pick it. The race may have changed; look again.")).toBeTruthy();
  });

  it("opens from a race's Inbox row at a checked route", () => {
    const href = raceHref("alice:primary", RACE.id);
    expect(href).toBe(`/race/alice%3Aprimary/${RACE.id}`);
    expect(parseRaceParams({ computer: "alice:primary", race: RACE.id })).toEqual({ computerId: "alice:primary", raceId: RACE.id });
    expect(parseRaceParams({ computer: "alice:primary", race: "../x" })).toBeNull();
  });
});
