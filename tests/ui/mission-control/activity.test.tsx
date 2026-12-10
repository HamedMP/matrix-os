// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MissionControlApp, PermissionRulesPage, createMissionFixtureClient } from "../../../packages/ui/src/mission-control/index.js";
import { studioHost } from "../../../packages/ui/src/studio/registry/studio-host.js";

const NOW = new Date("2026-12-09T10:00:00.000Z");
const now = () => NOW;
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
  Element.prototype.scrollIntoView ??= vi.fn();
  Element.prototype.hasPointerCapture ??= vi.fn(() => false);
});
afterEach(cleanup);

describe("85.8 Activity · approval with Always allow, hard denies can't be allowed", () => {
  it("offers the counts-only rule hint and makes an agent rule that also approves the prompt", async () => {
    const fixture = createMissionFixtureClient({ now });
    const create = vi.spyOn(fixture.permissionRules, "create");
    render(<MissionControlApp client={fixture} now={NOW} initialTab="activity" />);
    expect(await screen.findByText("ux-pass asked Run tests 7× today.")).toBeTruthy();
    const card = screen.getByRole("article", { name: "ux-pass wants to run pnpm vitest run tests/ui/agents" });
    expect(within(card).getByText("Run tests · bound · 1:42 left")).toBeTruthy();
    await act(async () => { fireEvent.keyDown(within(card).getByRole("button", { name: "Always allow…" }), { key: "Enter" }); });
    expect(await screen.findByText("Approves now · expires 30d unused · revocable.")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /All agents in matrix-os/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /For ux-pass only/ }));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ approvalId: "apr-ux-1", scope: "agent", matchPrefix: undefined }));
    await waitFor(() => expect(screen.queryByRole("article", { name: /ux-pass wants to run/ })).toBeNull());
  });

  // Fault: a push to main offered as a standing rule.
  it("locks a hard-deny prompt to Approve once and Deny", async () => {
    const fixture = createMissionFixtureClient({ now });
    const decide = vi.spyOn(fixture.activity, "decide");
    render(<MissionControlApp client={fixture} now={NOW} initialTab="activity" />);
    const card = await screen.findByRole("article", { name: "ws4-agents wants to run git push origin main" });
    expect(within(card).queryByRole("button", { name: "Always allow…" })).toBeNull();
    expect(within(card).getByText("Locked")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Approve once" }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith({ approvalId: "apr-ws4-1", decision: "allow_once" }));
  });

  it("edits the match prefix before making the rule", async () => {
    const fixture = createMissionFixtureClient({ now });
    const create = vi.spyOn(fixture.permissionRules, "create");
    render(<MissionControlApp client={fixture} now={NOW} initialTab="activity" />);
    const card = await screen.findByRole("article", { name: /ws6-rabbits wants to run/ });
    await act(async () => { fireEvent.keyDown(within(card).getByRole("button", { name: "Always allow…" }), { key: "Enter" }); });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Edit the match/ }));
    fireEvent.change(within(card).getByRole("textbox", { name: "Match prefix" }), { target: { value: "pnpm install --frozen-lockfile" } });
    fireEvent.click(within(card).getByRole("button", { name: "Allow for ws6-rabbits" }));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ approvalId: "apr-ws6-1", scope: "agent", matchPrefix: ["pnpm", "install", "--frozen-lockfile"] }));
  });
});

describe("85.11 Activity · sign-in, out of usage and Maybe blocked", () => {
  // Fault: "Sign in to Codex in Settings › …" was text only; the owner had to find the page themselves (Figma 3324:218308).
  it("signs in from the row: Sign in to Codex opens Settings › Agents & providers", async () => {
    const openSettings = vi.spyOn(studioHost.host, "openSettings").mockImplementation(() => undefined);
    render(<MissionControlApp client={createMissionFixtureClient({ now })} now={NOW} initialTab="activity" />);
    const needsYou = await screen.findByRole("region", { name: "Needs you" });
    fireEvent.click(within(needsYou).getByRole("button", { name: "Sign in to Codex" }));
    expect(openSettings).toHaveBeenCalledWith("agents-providers");
    openSettings.mockRestore();
  });

  it("lists every blocked kind with its action and keeps guesses apart, without actions that type into the agent", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} now={NOW} initialTab="activity" />);
    const needsYou = await screen.findByRole("region", { name: "Needs you" });
    expect(within(needsYou).getByText("Codex signed out")).toBeTruthy();
    expect(within(needsYou).getByText("Sign-in")).toBeTruthy();
    expect(within(needsYou).getByRole("button", { name: "Move to Codex…" })).toBeTruthy();
    const maybe = screen.getByRole("region", { name: "Maybe blocked" });
    expect(within(maybe).getByText("Guessed from output")).toBeTruthy();
    expect(within(within(maybe).getByRole("list")).getAllByRole("button").map((button) => button.textContent)).toEqual(["Not blocked"]);
    fireEvent.click(within(maybe).getByRole("button", { name: "Not blocked" }));
    expect(screen.queryByRole("region", { name: "Maybe blocked" })).toBeNull();
  });

  it("opens the blocked agent's page from its Needs you row, so a question can be answered there", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} now={NOW} initialTab="activity" />);
    const needsYou = await screen.findByRole("region", { name: "Needs you" });
    const stalled = within(needsYou).getByText("No progress for 42m").closest("li")!;
    fireEvent.click(within(stalled as HTMLElement).getByRole("button", { name: "Open agent" }));
    expect(await screen.findByTestId("agent-page")).toBeTruthy();
  });
});

describe("85.20 Memory pressure caught early · reclaim with one tap", () => {
  it("lists only provably idle items with their undo, and reclaims the chosen subset", async () => {
    const fixture = createMissionFixtureClient({ now, story: "pressure" });
    const reclaim = vi.spyOn(fixture.capacity, "reclaim");
    render(<MissionControlApp client={fixture} now={NOW} initialTab="activity" />);
    expect(await screen.findByText("Memory pressure · This computer")).toBeTruthy();
    expect(screen.getByText("PSI 14% · swap +2.1 GB · 1.2/16 GB free · placements paused.")).toBeTruthy();
    const panel = screen.getByTestId("reclaim");
    expect(within(panel).getByText("Reclaim 6.2 GB · This computer")).toBeTruthy();
    expect(within(panel).getByText("0.2 GB · Trash 24h")).toBeTruthy();
    expect(screen.getByText("2 unsaved editors")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Choose…" }));
    fireEvent.click(within(panel).getByRole("checkbox", { name: "ws9-docs · opencode (finished 40m ago)" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Reclaim 4.8 GB" }));
    await waitFor(() => expect(reclaim).toHaveBeenCalledWith({ proposalId: "rc-1", itemIds: ["rc-1b", "rc-1c", "rc-1d"], baseRevision: 0 }));
  });
});

describe("85.9 Settings › Permission rules", () => {
  it("groups agent and project rules, locks the hard denies, and revokes after the server confirms", async () => {
    const fixture = createMissionFixtureClient({ now });
    render(<PermissionRulesPage client={fixture} now={NOW} />);
    expect(await screen.findByRole("tab", { name: "All rules · 4" })).toBeTruthy();
    const agentRules = screen.getByRole("region", { name: "Agent rules" });
    expect(within(agentRules).getByText("Run tests · pnpm vitest run …")).toBeTruthy();
    expect(within(agentRules).getByText("ux-pass · 14× · 3m ago")).toBeTruthy();
    expect(within(agentRules).getByText("ws9-d2-runs · 6× · 1h ago · 5d left")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Project rules" })).getByText("Project · kiki")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Hard denies" })).getAllByText("Never allowed")).toHaveLength(3);
    fireEvent.click(within(agentRules).getAllByRole("button", { name: "Revoke" })[0]!);
    await waitFor(() => expect(screen.getByRole("tab", { name: "All rules · 3" })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: "Audit log" }));
    expect(screen.getByRole("region", { name: "Audit log" })).toBeTruthy();
  });

  it("shows the empty state with no rules", async () => {
    render(<PermissionRulesPage client={createMissionFixtureClient({ scenario: "empty" })} />);
    expect(await screen.findByText("No standing rules")).toBeTruthy();
  });
});
