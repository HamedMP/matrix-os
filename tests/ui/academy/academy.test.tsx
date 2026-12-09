// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AcademyApp, AcademySettingsPanel, createAcademyFixtureClient, createAcademyOrgFixtureClient, registerAcademyStudio,
} from "../../../packages/ui/src/academy/index.js";
import { railItems, tabSurfaces, visibleEntries } from "../../../packages/ui/src/studio/registry/registries.js";
import { settingsPages } from "../../../packages/ui/src/settings/registry.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);

describe("Academy home (86.1, 86.6)", () => {
  it("shows today's lesson, stats, picks and tracks with the tutor column", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ now })} computerId="local" />);
    const today = await screen.findByTestId("today-lesson");
    expect(within(today).getByText("Set agent boundaries")).toBeTruthy();
    expect(screen.getByText("12 days")).toBeTruthy();
    expect(screen.getByText("Repeated pnpm test failures")).toBeTruthy();
    expect(screen.getAllByTestId("track-card")).toHaveLength(2);
    expect(screen.getByText("Your tutor")).toBeTruthy();
    // Team tab only with Academy for teams.
    expect(screen.queryByRole("tab", { name: "Team" })).toBeNull();
  });

  // Fault: zeros rendered as achievements for a new user (vacuous success).
  it("shows the no-data state with starter tracks instead of empty stats", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ scenario: "empty" })} computerId="local" />);
    expect(await screen.findByText("No usage data yet")).toBeTruthy();
    expect(screen.queryByText("0 days")).toBeNull();
    expect(screen.getByText("Starter tracks")).toBeTruthy();
  });

  it("shows Retry when Academy cannot load", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ scenario: "error" })} computerId="local" />);
    expect(await screen.findByText("Academy unavailable")).toBeTruthy();
  });
});

describe("Lessons (86.3, 86.4)", () => {
  it("starts today's lesson, fails the first check with the criterion, then passes and keeps", async () => {
    const client = createAcademyFixtureClient({ now });
    const keep = vi.spyOn(client.runs, "keep");
    render(<AcademyApp client={client} computerId="local" />);
    fireEvent.click(await screen.findByRole("button", { name: "Start lesson" }));
    const run = await screen.findByTestId("lesson-run");
    expect((within(run).getByRole("button", { name: "Keep" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(run).getByRole("button", { name: "Run check" }));
    expect(await within(run).findByText(/Permission profile not saved/)).toBeTruthy();
    fireEvent.click(within(run).getByRole("button", { name: "Run check" }));
    expect(await within(run).findByText("Passed · +20 points")).toBeTruthy();
    fireEvent.click(within(run).getByRole("button", { name: "Keep" }));
    await waitFor(() => expect(keep).toHaveBeenCalled());
  });

  it("marks lessons proven by history in the track detail", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ now })} computerId="local" />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Continue" }))[0]!);
    const detail = await screen.findByTestId("track-detail");
    expect(within(detail).getByText(/done from your history/)).toBeTruthy();
  });
});

describe("Profile, certificates and team (86.2, 86.7, 86.9, 86.12)", () => {
  it("lists skills with evidence and publishes a certificate", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ now })} computerId="local" initialTab="profile" />);
    expect(await screen.findByText("Recovering from failures")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Certificates" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create verify link" }));
    expect(await screen.findByText("https://matrix-os.com/cert/cert-1")).toBeTruthy();
  });

  // Fault: a team under 5 people shown with numbers, which identifies individuals.
  it("hides groups under 5 people and shows Contact us when teams are off", async () => {
    render(<AcademyApp client={createAcademyFixtureClient({ now })} orgClient={createAcademyOrgFixtureClient()} orgId="org" computerId="local" initialTab="team" />);
    const team = await screen.findByTestId("academy-team");
    const design = within(team).getByText("Design").closest("tr")!;
    expect(within(design).getByText("Too few people to show")).toBeTruthy();
    cleanup();
    render(<AcademyApp client={createAcademyFixtureClient({ now })} orgClient={createAcademyOrgFixtureClient({ enabled: false })} orgId="org" computerId="local" initialTab="team" />);
    expect(await screen.findByText("Academy for teams")).toBeTruthy();
  });

  it("saves the team contribution opt-out", async () => {
    render(<AcademySettingsPanel client={createAcademyFixtureClient()} />);
    const toggle = await screen.findByRole("switch", { name: "Share progress with my team" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByRole("switch", { name: "Share progress with my team" }).getAttribute("aria-checked")).toBe("false"));
  });
});

describe("registerAcademyStudio", () => {
  it("adds a flagged rail item, tab surface and Settings page", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    const Surface = () => null;
    const remove = registerAcademyStudio(host, Surface);
    railItems.get("academy")!.onSelect!();
    expect(host.openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "local", path: "__academy__" }, { title: "Academy" });
    expect(visibleEntries(railItems.list(), () => false).some((item) => item.id === "academy")).toBe(false);
    expect(tabSurfaces.get("builtin:__academy__")?.component).toBe(Surface);
    expect(settingsPages.get("academy")?.flag).toBe("studio_v2_academy");
    remove();
    expect(railItems.get("academy")).toBeUndefined();
  });
});
