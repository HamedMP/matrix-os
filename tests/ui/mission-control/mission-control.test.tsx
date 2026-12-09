// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BOARD_VISIBLE_ROWS, createMissionFixtureClient, hiddenGoalsLine, layerStateLine, missionClient, moveSteps, pct, programCountPills, registerMissionControlStudio,
  setMissionClientResolver, sortGoals, untilReset,
} from "../../../packages/ui/src/mission-control/index.js";
import { mentionQuery } from "../../../packages/ui/src/mission-control/MentionComposer.js";
import { ago, counted } from "../../../packages/ui/src/mission-control/board-model.js";
import { settingsPages, visibleSettingsPages } from "../../../packages/ui/src/settings/registry.js";
import { studioCommands, tabSurfaces, visibleEntries } from "../../../packages/ui/src/studio/registry/registries.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);

describe("board model", () => {
  it("creates a fresh owner's first goal from the computer actually shown in the fixture", async () => {
    const client = createMissionFixtureClient({ now, story: "first-goal" });
    expect(await client.goals.list()).toMatchObject({ program: null, goals: [] });
    const fleet = await client.fleet.get();
    const input = {
      title: "Verify launch", clientRequestId: "ee7807f0-846c-4bfd-ab59-48511c596166",
      computerIds: [fleet.computers[0]!.computerId], agentMix: [{ harness: "codex" as const, count: 1 }],
      needsYouRouting: "inbox" as const, stopAt: { budgetMinor: null, maxHours: 1 },
    };
    const goal = await client.goals.create(input);
    expect(await client.goals.create(input)).toEqual(goal);
    const { program, goals } = await client.goals.list();
    expect(program).toMatchObject({ name: "My goals", goalCount: 1, agentCount: 0, computerCount: 1 });
    expect(goals).toEqual([goal]);
    expect(await client.goals.get({ goalId: goal.id })).toMatchObject({ plan: { ...input, programId: program!.id } });
    const populated = createMissionFixtureClient({ now });
    const targets = (await populated.fleet.get()).computers.slice(0, 2).map(computer => computer.computerId);
    await populated.goals.create({ ...input, computerIds: targets });
    expect((await populated.goals.list()).program).toMatchObject({ name: "My goals", computerCount: 2, goalCount: 1 });
  });

  it("sorts failed > needs you > stalled > done > on track and never prints unknown as 0", async () => {
    const { goals, program } = await createMissionFixtureClient({ now }).goals.list();
    const order = sortGoals(goals).map((goal) => goal.state);
    expect(order.slice(0, 6)).toEqual(["failed", "needs_you", "needs_you", "needs_you", "stalled", "stalled"]);
    expect(order.at(-1)).toBe("on_track");
    expect(programCountPills(program!).map((pill) => pill.text)).toEqual(["7 on track", "2 stalled", "3 need you", "1 failed"]);
    expect(hiddenGoalsLine(sortGoals(goals), BOARD_VISIBLE_ROWS)).toBe("+9 goals · 2 done");
    expect(pct(null)).toBe("—");
  });

  // Faults seen live on QA :3890: "GitHub now ago" and "1 goals · 0 agents on 1 computers".
  it("says 'just now' instead of 'now ago' and counts in the singular for one", () => {
    const at = new Date("2026-12-09T10:00:00.000Z");
    expect(ago("2026-12-09T09:59:40.000Z", at)).toBe("just now");
    expect(ago("2026-12-09T09:55:00.000Z", at)).toBe("5m ago");
    expect(ago(null, at)).toBe("—");
    expect(counted(1, "goal")).toBe("1 goal");
    expect(counted(0, "agent")).toBe("0 agents");
    expect(counted(3, "computer")).toBe("3 computers");
  });

  it("writes reset times and layer states the way 85.2 and 85.5 show them", () => {
    const at = new Date("2026-12-09T10:00:00.000Z");
    expect(untilReset("2026-12-09T10:48:00.000Z", at)).toBe("48m");
    expect(untilReset("2026-12-09T14:00:00.000Z", at)).toBe("4h");
    expect(untilReset("2026-12-10T09:00:00.000Z", at)).toBe("Thu");
    expect(untilReset(null, at)).toBe("—");
    const layer = { ordinal: 3, title: "D2a", prNumber: 4207, branch: null, reviewScore: 5, ci: "pass" as const };
    expect(layerStateLine({ ...layer, state: "review" }, 0)).toBe("5/5 · CI ✓ · ready");
    expect(layerStateLine({ ...layer, state: "in_progress", reviewScore: 3, ci: "unknown" }, 2)).toBe("3/5 · 2 findings");
    expect(layerStateLine({ ...layer, state: "planned", reviewScore: null }, 0)).toBe("not started");
    // Fault: a CI result nobody reported rendered as passing.
    expect(layerStateLine({ ...layer, state: "review", ci: "unknown" }, 0)).toBe("5/5 · CI —");
  });

  it("derives the four move steps from the committed move state (85.7)", async () => {
    const [moving] = await createMissionFixtureClient({ now }).moves.list();
    expect(moveSteps(moving!)).toEqual([
      { text: "Summary written (1.8 KB)", status: "done" },
      { text: "1 approval reset", status: "done" },
      { text: "Starting Codex · Main computer…", status: "current" },
      { text: "Stop Claude after start", status: "waiting" },
    ]);
  });

  it("finds the @query being typed", () => {
    expect(mentionQuery("Compare @ws9")).toBe("ws9");
    expect(mentionQuery("@")).toBe("");
    expect(mentionQuery("mail me@example.com")).toBeNull();
    expect(mentionQuery("done @ws9 ")).toBeNull();
  });
});

describe("Studio tokens (85.12, 85.18, 85.23 dark)", () => {
  // Fault: a hard-coded colour that stays light in Dark mode.
  it("styles mission control with Studio tokens only, so Dark follows Settings › Appearance", () => {
    const css = readFileSync(path.join(process.cwd(), "packages/ui/src/mission-control/mission-control.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/rgba?\(|hsla?\(/);
    for (const name of css.matchAll(/var\((--[a-z0-9-]+)/g)) expect(name[1]).toMatch(/^--studio-/);
  });
});

describe("registerMissionControlStudio", () => {
  it("registers the Board surface, command and Settings page, all hidden while agents_mission_control is off", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    const remove = registerMissionControlStudio(host);
    studioCommands.get("agents.board.open")!.run();
    expect(host.openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "local", path: "__mission-control__" }, { title: "Board" });
    expect(visibleEntries(tabSurfaces.list(), () => false).some((s) => s.id === "builtin:__mission-control__")).toBe(false);
    expect(visibleSettingsPages(settingsPages.list(), (flag) => flag === "agents_mission_control").some((p) => p.id === "permission-rules")).toBe(true);
    remove();
    expect(tabSurfaces.get("builtin:__mission-control__")).toBeUndefined();
  });
});

describe("missionClient swap point", () => {
  // Fault: an unbound host showing invented fixture rows as if they were real.
  it("fails closed until a host binds its computer, then uses the bound client", async () => {
    await expect(missionClient().goals.list()).rejects.toThrow("unavailable");
    const bound = createMissionFixtureClient({ now });
    const undo = setMissionClientResolver(() => bound);
    expect(missionClient()).toBe(bound);
    undo();
    await expect(missionClient().fleet.get()).rejects.toThrow("unavailable");
  });
});
