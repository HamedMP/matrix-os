// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AcademyApp, AcademySettingsPanel, createAcademyFixtureClient, createAcademyWorkshopFixtureClient, registerAcademyStudio,
} from "../../../packages/ui/src/academy/index.js";
import { railItems, tabSurfaceMeta, tabSurfaces, visibleEntries } from "../../../packages/ui/src/studio/registry/registries.js";
import { settingsPages } from "../../../packages/ui/src/settings/registry.js";
import { StudioPageBackContext } from "../../../packages/ui/src/studio/shell/StudioPage.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);
beforeAll(() => { HTMLElement.prototype.scrollIntoView ??= vi.fn(); });

describe("Academy home (86.1, 86.8)", () => {
  it("shows today's lesson, the four stats, picks, two tracks and the tutor column", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ now })} computerId="local" />);
    const today = await screen.findByTestId("today-lesson");
    expect(within(today).getByText("Set agent boundaries")).toBeTruthy();
    expect(within(today).getByText("Throwaway worktree on matrix-os. Keep only what works.")).toBeTruthy();
    expect(screen.getByText("12 days")).toBeTruthy();
    expect(screen.getByText("5 of 11")).toBeTruthy();
    expect(screen.getByText("≈ 3 h / week")).toBeTruthy();
    expect(screen.getAllByTestId("insight-pick")).toHaveLength(2);
    expect(screen.getAllByTestId("track-card")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "See all 12" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /1,284 sessions/ })).toBeTruthy();
    const tutor = screen.getByTestId("academy-tutor");
    expect(within(tutor).getByText("Tutor role · Main computer")).toBeTruthy();
    expect(screen.getByText("Goal: 1 lesson or fix/day. 1 freeze left.")).toBeTruthy();
    expect(screen.getByLabelText("sun today")).toBeTruthy();
    // Team and Workshops only with their flags.
    expect(screen.queryByRole("tab", { name: "Team" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Workshops" })).toBeNull();
  });

  it("dismisses an AI Insights pick", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ now })} computerId="local" />);
    const pick = (await screen.findAllByTestId("insight-pick"))[0]!;
    fireEvent.click(within(pick).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.getAllByTestId("insight-pick")).toHaveLength(1));
    expect(screen.queryByText("Repeated pnpm test failures")).toBeNull();
  });

  // 86.8: Dark follows the Studio tokens; a literal colour would stay light in Dark.
  it("styles Academy with Studio tokens only", () => {
    const css = readFileSync(path.resolve(__dirname, "../../../packages/ui/src/academy/academy.css"), "utf8");
    expect(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(css)).toBe(false);
  });

  it("shows Retry when Academy cannot load", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ scenario: "error" })} computerId="local" />);
    expect(await screen.findByText("Academy unavailable")).toBeTruthy();
  });
});

describe("No usage data and first run (86.6, 86.5)", () => {
  // Fault: zeros rendered as achievements for a new user (vacuous success).
  it("offers the placement and starter tracks instead of empty stats", async () => {
    const client = createAcademyFixtureClient({ scenario: "empty", now });
    const start = vi.spyOn(client.lessons, "start");
    render(<AcademyApp client={client} computerId="local" />);
    expect(await screen.findByText("Find your AI level")).toBeTruthy();
    expect(screen.queryByText("0 days")).toBeNull();
    expect(screen.getByText("Start here")).toBeTruthy();
    expect(screen.getAllByTestId("track-card")).toHaveLength(3);
    expect(screen.getByText("Needs 10+ sessions or placement.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Advent" }).getAttribute("href")).toBe("https://matrix.page/advent");
    fireEvent.click(screen.getByRole("button", { name: "Start placement" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith({ lessonId: "prompting-foundations-l1", computerId: "local", project: null }));
  });

  it("uploads only the chosen history sources and shows progress", async () => {
    const client = createAcademyFixtureClient({ scenario: "empty", now });
    const upload = vi.spyOn(client.history, "upload");
    render(<AcademyApp client={client} computerId="local" />);
    fireEvent.click(await screen.findByRole("button", { name: "Upload history" }));
    const first = await screen.findByTestId("academy-first-run");
    expect(screen.queryByRole("tab", { name: "Home" })).toBeNull();
    expect(within(first).getByText("Build your skill profile")).toBeTruthy();
    const cursor = within(first).getByRole("checkbox", { name: /Cursor/ }) as HTMLInputElement;
    expect(cursor.checked).toBe(false);
    fireEvent.click(within(first).getByRole("button", { name: "Product manager" }));
    fireEvent.click(within(first).getByRole("button", { name: "Upload history" }));
    await waitFor(() => expect(upload).toHaveBeenCalledWith({ sources: ["claude-code", "codex"], goal: "product_manager" }));
    expect(await screen.findByText("Analyzing · 62%")).toBeTruthy();
  });

  it("cannot upload with no source selected", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ scenario: "empty", now })} computerId="local" />);
    fireEvent.click(await screen.findByRole("button", { name: "Upload history" }));
    const first = await screen.findByTestId("academy-first-run");
    fireEvent.click(within(first).getByRole("checkbox", { name: /Claude Code/ }));
    fireEvent.click(within(first).getByRole("checkbox", { name: /Codex/ }));
    expect((within(first).getByRole("button", { name: "Upload history" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Skill profile (86.2)", () => {
  it("groups skills by state with evidence, time and tokens and the gap plan", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ now })} computerId="local" initialTab="profile" now={now} />);
    const profile = await screen.findByTestId("skill-profile");
    expect(within(profile).getByText("Never tried · 2")).toBeTruthy();
    expect(within(profile).getByText("Losing time · 2")).toBeTruthy();
    expect(within(profile).getByText("Same failure re-run 23×")).toBeTruthy();
    expect(within(profile).getByText("48.2M")).toBeTruthy();
    expect(within(profile).getByText("Cursor · not uploaded")).toBeTruthy();
    expect(within(profile).getByText("Style: Orchestrator · Night owl · Clear briefer")).toBeTruthy();
    expect(within(profile).getByText("3 lessons cover 4 of 5 gaps (35 min).")).toBeTruthy();
    expect(within(profile).getByText(/1,284 sessions · 90d · Main computer \(2h ago\)/)).toBeTruthy();
  });

  it("says not enough data without history", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ scenario: "empty", now })} computerId="local" initialTab="profile" />);
    expect(await screen.findByText("Not enough data")).toBeTruthy();
  });
});

describe("Tracks and lessons (86.3, 86.4, 86.14)", () => {
  it("keeps the desktop track and workshop actions beside their content", async () => {
    const stylesheet = document.createElement("style");
    stylesheet.textContent = ["studio-section/studio-section.css", "academy/academy.css"]
      .map((file) => readFileSync(path.resolve("packages/ui/src", file), "utf8")).join("\n");
    document.head.append(stylesheet);
    try {
      render(<AcademyApp client={createAcademyFixtureClient({ now })} workshopClient={createAcademyWorkshopFixtureClient({ now })} computerId="local" initialTab="tracks" now={now} />);
      const card = (await screen.findAllByTestId("track-card")).find((item) => item.textContent?.includes("Agentic coding"));
      expect(card).toBeDefined();
      fireEvent.click(within(card!).getByRole("button", { name: "Continue" }));
      const detail = await screen.findByTestId("track-detail");
      const hero = within(detail).getByRole("heading", { name: "Agentic coding" }).closest(".ac-hero");
      expect(hero).not.toBeNull();
      expect(getComputedStyle(hero!).flexDirection).toBe("row");
      expect(getComputedStyle(hero!).flexWrap).toBe("wrap");
      fireEvent.click(screen.getByRole("tab", { name: "Workshops" }));
      const exercise = await screen.findByRole("region", { name: "Exercise" });
      expect(getComputedStyle(exercise).flexDirection).toBe("row");
      expect(getComputedStyle(exercise).flexWrap).toBe("wrap");
    } finally {
      stylesheet.remove();
    }
  });

  it("shows lessons done, current, upcoming and locked with the current lesson's checks", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ now })} computerId="local" />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Continue" }))[0]!);
    const detail = await screen.findByTestId("track-detail");
    expect(within(detail).getByText("7 min · done Dec 5")).toBeTruthy();
    expect(within(detail).getByText("9 min · done Dec 7")).toBeTruthy();
    expect(within(detail).getByText("8 min · exercise in your repo")).toBeTruthy();
    expect(within(detail).getByText("Unlocks after lesson 4")).toBeTruthy();
    expect(within(detail).getByText("Lesson 3 checks")).toBeTruthy();
    expect(within(detail).getByText("git push blocked by profile")).toBeTruthy();
    expect(within(detail).getByText("2 of 6 done")).toBeTruthy();
    fireEvent.keyDown(within(detail).getByRole("combobox", { name: "Practice project" }), { key: "ArrowDown" });
    const projectOption = await screen.findByRole("option", { name: /matrix-os · Main computer/ });
    expect(projectOption.closest(".ph-no-capture")).not.toBeNull();
  });

  it("runs a lesson: the first check names what failed, the second passes, then Keep", async () => {
    const client = createAcademyFixtureClient({ now });
    const keep = vi.spyOn(client.runs, "keep");
    render(<AcademyApp client={client} computerId="local" />);
    fireEvent.click(await screen.findByRole("button", { name: "Start lesson" }));
    const run = await screen.findByTestId("lesson-run");
    expect(await within(run).findByText("Allow pnpm test, block git push, verify block.")).toBeTruthy();
    expect(within(run).getByText("Agentic coding · Lesson 3 of 6")).toBeTruthy();
    fireEvent.click(within(run).getByRole("button", { name: "Run check" }));
    expect(await within(run).findByText("Not yet")).toBeTruthy();
    expect(within(run).getByText("git push blocked by profile")).toBeTruthy();
    expect(within(run).queryByRole("button", { name: "Keep changes" })).toBeNull();
    fireEvent.click(within(run).getByRole("button", { name: "Run check" }));
    expect(await within(run).findByText("Check passed · +20 points")).toBeTruthy();
    expect(within(run).getByText("~30 prompts/day saved. Keep in real checkout?")).toBeTruthy();
    fireEvent.click(within(run).getByRole("button", { name: "Keep changes" }));
    await waitFor(() => expect(keep).toHaveBeenCalledWith({ runId: "run-1" }));
    await waitFor(() => expect(screen.queryByTestId("lesson-run")).toBeNull());
  });

  it("reveals hints one at a time", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ now })} computerId="local" />);
    fireEvent.click(await screen.findByRole("button", { name: "Start lesson" }));
    const run = await screen.findByTestId("lesson-run");
    fireEvent.click(await within(run).findByRole("button", { name: "Hint (2)" }));
    expect(within(run).getByText("Profiles live in .claude/settings.json.")).toBeTruthy();
    expect(within(run).getByRole("button", { name: "Hint (1)" })).toBeTruthy();
  });

  it("shows the live workshop strip on a participant's seat and raises a hand", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ now })} workshopClient={createAcademyWorkshopFixtureClient({ now })} computerId="local" now={now} />);
    fireEvent.click(await screen.findByRole("button", { name: "Start lesson" }));
    const banner = await screen.findByTestId("seat-banner");
    expect(within(banner).getByText("#4 · 140 pts · Sara")).toBeTruthy();
    expect(within(banner).getByText("Seat 10 · resets after session. Export to keep.")).toBeTruthy();
    fireEvent.click(within(banner).getByRole("button", { name: "Raise hand" }));
    expect(await within(banner).findByRole("button", { name: "Lower hand" })).toBeTruthy();
  });
});

describe("Certificates (86.7)", () => {
  it("is private by default, shows the 30-day impact and publishes a revocable verify link", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ now })} computerId="local" initialTab="certificates" />);
    const detail = await screen.findByTestId("certificate-detail");
    expect(within(detail).getByText("Agentic coding complete")).toBeTruthy();
    expect(within(detail).getByText("Sara Lindqvist")).toBeTruthy();
    expect(within(detail).getByText("Private · not published")).toBeTruthy();
    expect(within(detail).getByText("212 / week")).toBeTruthy();
    expect(within(detail).getByText("31 / week")).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: "Publish link" }));
    expect(await screen.findByText("https://app.matrix-os.com/cert/cert-agentic-coding")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Make private" }));
    expect(await screen.findByText("Private · not published")).toBeTruthy();
    expect(screen.queryByText("https://app.matrix-os.com/cert/cert-agentic-coding")).toBeNull();
  });
});

describe("Settings › Academy", () => {
  it("saves the team contribution opt-out", async () => {
    render(<AcademySettingsPanel client={createAcademyFixtureClient()} />);
    const toggle = await screen.findByRole("switch", { name: "Share progress with my team" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByRole("switch", { name: "Share progress with my team" }).getAttribute("aria-checked")).toBe("false"));
  });
});

describe("registerAcademyStudio", () => {
  it("returns to the previous app from the full-page Academy header", async () => {
    const onBack = vi.fn();
    render(<StudioPageBackContext.Provider value={onBack}>
      <AcademyApp client={createAcademyFixtureClient()} computerId="local" />
    </StudioPageBackContext.Provider>);
    fireEvent.click(await screen.findByRole("button", { name: "Back to app" }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("opens Academy as a full Studio page from the flagged rail item", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    const Surface = () => null;
    const remove = registerAcademyStudio(host, Surface);
    railItems.get("academy")!.onSelect!();
    expect(host.openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "local", path: "__academy__" }, { title: "Academy" });
    expect(visibleEntries(railItems.list(), () => false).some((item) => item.id === "academy")).toBe(false);
    expect(tabSurfaces.get("builtin:__academy__")?.component).toBe(Surface);
    expect(tabSurfaceMeta(host.openTab.mock.calls[0]![0])).toMatchObject({ page: true, railId: "academy" });
    expect(settingsPages.get("academy")?.flag).toBe("studio_v2_academy");
    remove();
    expect(railItems.get("academy")).toBeUndefined();
  });
});
