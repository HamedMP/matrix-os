// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  MissionControlApp, PermissionRulesPage, createMissionFixtureClient, pct, programCountPills, registerMissionControlStudio, sortGoals,
} from "../../../packages/ui/src/mission-control/index.js";
import { settingsPages, visibleSettingsPages } from "../../../packages/ui/src/settings/registry.js";
import { studioCommands, tabSurfaces, visibleEntries } from "../../../packages/ui/src/studio/registry/registries.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(cleanup);

describe("board model", () => {
  it("sorts failed > needs you > stalled > done > on track and never prints unknown as 0", async () => {
    const { goals, program } = await createMissionFixtureClient({ now }).goals.list();
    expect(sortGoals(goals).map((goal) => goal.state)).toEqual(["failed", "needs_you", "stalled", "on_track", "on_track"]);
    expect(programCountPills(program!).map((pill) => pill.text)).toEqual(["2 on track", "1 stalled", "1 need you", "1 failed"]);
    expect(pct(null)).toBe("—");
  });
});

describe("Board (85.1, 85.2, 85.5, 85.13)", () => {
  it("lists goals worst first, opens a goal drawer and the fleet drawer", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} />);
    const rows = await screen.findAllByTestId("board-row");
    expect(within(rows[0]!).getByText("WS-11 Team & org")).toBeTruthy();
    expect(rows.find((row) => row.getAttribute("data-tone") === "stalled")).toBeTruthy();
    fireEvent.click(within(rows[2]!).getByRole("button", { name: /WS-9/ }));
    const drawer = await screen.findByTestId("goal-drawer");
    expect(within(drawer).getByText("Stalled 42m · ws9-d2 no progress", { selector: ".sx-banner span" })).toBeTruthy();
    expect(within(drawer).getAllByText("QA not reported").length).toBe(4);
    fireEvent.click(screen.getByRole("button", { name: "Open fleet" }));
    expect(await screen.findByText("runs out in about 40 min")).toBeTruthy();
    expect(screen.getByText(/Reclaim 3.1 GB/)).toBeTruthy();
  });

  it("moves a stalled agent to the recommended target", async () => {
    const client = createMissionFixtureClient({ now });
    const start = vi.spyOn(client.moves, "start");
    render(<MissionControlApp client={client} />);
    fireEvent.click(within((await screen.findAllByTestId("board-row"))[2]!).getByRole("button", { name: /WS-9/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Move…" }));
    const dialog = await screen.findByRole("dialog");
    // Fault: a signed-out target is offered as movable.
    expect((within(dialog).getByText("Codex is signed out on build-server").closest("button") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith(expect.objectContaining({ nodeIds: ["ws9-d2"], to: { harness: "codex", accountId: "acct-codex" } })));
  });

  it("opens an agent page as ordered blocks with breadcrumbs back to the Board", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} initialAgent="ws9-d2" />);
    expect(await screen.findByText("finished · not picked up")).toBeTruthy();
    expect(screen.getByText(/Moved from Claude to Codex/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Board" }));
    expect(await screen.findByTestId("mission-board")).toBeTruthy();
  });

  it("shows the empty program and the error states", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ scenario: "empty" })} />);
    expect(await screen.findByText("Group agents into a program to track goals")).toBeTruthy();
    expect(screen.queryByTestId("fleet-strip")).toBeNull();
    cleanup();
    render(<MissionControlApp client={createMissionFixtureClient({ scenario: "error" })} />);
    expect(await screen.findByText("Board unavailable")).toBeTruthy();
  });
});

describe("Settings › Permission rules (85.9)", () => {
  it("revokes a rule and keeps the hard-deny list locked", async () => {
    render(<PermissionRulesPage client={createMissionFixtureClient({ now })} />);
    expect(await screen.findByText("git merge pr")).toBeTruthy();
    const revokes = screen.getAllByRole("button", { name: "Revoke" });
    expect(revokes).toHaveLength(2);
    fireEvent.click(revokes[0]!);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Revoke" })).toHaveLength(1));
  });

  it("shows the empty state with no rules", async () => {
    render(<PermissionRulesPage client={createMissionFixtureClient({ scenario: "empty" })} />);
    expect(await screen.findByText("No standing rules")).toBeTruthy();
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
