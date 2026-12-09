import { describe, expect, it } from "vitest";

import { academyHomeView, MobileAcademyHomeSchema } from "../../packages/contracts/src/mobile.js";

const HOME = MobileAcademyHomeSchema.parse({
  today: { lessonId: "set-boundaries", trackId: "agentic-coding", title: "Set agent boundaries", minutes: 8, position: "2 of 6", why: "You approve the same command often", project: "matrix-os" },
  stats: { lessonsDone: 9, lessonsThisWeek: 5, findingsFixed: 2, findingsTotal: 7, hoursBackPerWeek: 1.5 },
  streak: { current: 12, best: 20, freezes: 1, week: ["done", "done", "done", "done", "done", "today", "future"] },
  picks: [{ id: "pick_1", title: "Repeated pnpm test failures", detail: "23× this month · ~41 min", severity: "medium", trackId: "agentic-coding", lessonId: "fix-flakes", minutes: 10 }],
  tracks: [{ id: "agentic-coding", version: 1, title: "Agentic coding", blurb: "", roles: [], lessonCount: 6, lessonsDone: 2, estimate: "1 h", meta: null, tag: null }],
  trackTotal: 4, skillCounts: {}, sessionCount: 120, tutor: null, hasData: true, placement: null, advent: null, refreshFailed: false,
});

describe("M18.1 Academy today (Figma 3361:228918)", () => {
  it("turns academy.home into the phone's home", () => {
    expect(academyHomeView(HOME)).toEqual({
      subtitle: "12-day streak · 5 lessons this week",
      today: { lessonId: "set-boundaries", trackId: "agentic-coding", label: "Today · 8 min", title: "Set agent boundaries", detail: "Throwaway worktree on matrix-os." },
      week: [
        { day: "M", state: "done" }, { day: "T", state: "done" }, { day: "W", state: "done" }, { day: "T", state: "done" },
        { day: "F", state: "done" }, { day: "S", state: "today" }, { day: "S", state: "future" },
      ],
      picks: [{ id: "pick_1", title: "Repeated pnpm test failures", detail: "23× this month · ~41 min", severity: "Medium", fix: "Fix (10m)", lessonId: "fix-flakes", trackId: "agentic-coding" }],
      tracks: [{ id: "agentic-coding", title: "Agentic coding", progress: "2 of 6", pct: 33 }],
    });
  });

  it("says when there is no lesson today", () => {
    expect(academyHomeView({ ...HOME, today: null }).today).toBeNull();
    expect(academyHomeView({ ...HOME, streak: { ...HOME.streak, current: 1 } }).subtitle).toBe("1-day streak · 5 lessons this week");
  });
});
