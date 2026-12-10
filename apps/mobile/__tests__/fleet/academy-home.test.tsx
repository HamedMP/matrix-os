jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn() }) }));
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { MobileAcademyHomeSchema } from "@matrix-os/contracts/mobile";

import { AcademyHomeScreen } from "../../components/fleet/AcademyHomeScreen";

const HOME = MobileAcademyHomeSchema.parse({
  today: { lessonId: "set-boundaries", trackId: "agentic-coding", title: "Set agent boundaries", minutes: 8, position: "2 of 6", why: "", project: "matrix-os" },
  stats: { lessonsDone: 9, lessonsThisWeek: 5, findingsFixed: 2, findingsTotal: 7, hoursBackPerWeek: null },
  streak: { current: 12, best: 20, freezes: 1, week: ["done", "done", "done", "done", "done", "today", "future"] },
  picks: [{ id: "pick_1", title: "Repeated pnpm test failures", detail: "23× this month · ~41 min", severity: "medium", trackId: "agentic-coding", lessonId: "fix-flakes", minutes: 10 }],
  tracks: [{ id: "agentic-coding", title: "Agentic coding", lessonCount: 6, lessonsDone: 2 }],
  hasData: true, refreshFailed: false,
});

describe("Native Academy today (M18.1, Figma 3361:228918)", () => {
  afterEach(cleanup);

  it("shows today's lesson, picks and tracks, and starts or dismisses", async () => {
    const onStart = jest.fn(async () => undefined);
    const onDismiss = jest.fn(async () => undefined);
    render(
      <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
        <AcademyHomeScreen home={HOME} error={null} computerLabel="Main computer" onStart={onStart} onDismiss={onDismiss} />
      </SafeAreaInsetsContext.Provider>,
    );
    expect(screen.getByText("12-day streak · 5 lessons this week")).toBeTruthy();
    expect(screen.getByText("Throwaway worktree on matrix-os.")).toBeTruthy();
    expect(screen.getByText("2 of 6")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Start lesson" })); });
    expect(onStart).toHaveBeenCalledWith("set-boundaries", "matrix-os");
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Dismiss" })); });
    expect(onDismiss).toHaveBeenCalledWith("pick_1");
  });
});
