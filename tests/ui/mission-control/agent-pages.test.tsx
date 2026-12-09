// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MissionControlApp, createMissionFixtureClient } from "../../../packages/ui/src/mission-control/index.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("agent page review fixes (P1, P2-5)", () => {
  it("shows the agent's newer blocks without the owner sending anything", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fixture = createMissionFixtureClient({ now });
    const first = await fixture.pages.get({ lineageId: "coordinator" });
    const get = vi.spyOn(fixture.pages, "get");
    render(<MissionControlApp client={fixture} initialAgent="coordinator" />);
    await screen.findByText("Plan WS-9 D2, split it into D2a and D2b, and spawn the agents.");
    get.mockResolvedValue({ ...first, blocks: [...first.blocks, { id: "b-co-99", position: "z9", revision: 0, createdAt: first.blocks[0]!.createdAt, kind: "note", text: "D2a restacked" }] });
    await act(async () => { vi.advanceTimersByTime(6_000); });
    expect(await screen.findByText(/D2a restacked/)).toBeTruthy();
  });

  // Fault: transcripts and terminal snapshots captured by session replay.
  it("keeps the whole agent page out of session replay", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} initialAgent="ws9-d1-broker" />);
    const page = await screen.findByTestId("agent-page");
    expect(page.classList.contains("ph-no-capture")).toBe(true);
  });
});

describe("85.14 Agent page · the coordinator as ordered blocks (and 85.4 results routed to the parent)", () => {
  it("renders messages, tools, the child-agent group, a delivered child result, a live embed and the rail", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} initialAgent="coordinator" />);
    const page = await screen.findByTestId("agent-page");
    expect(await within(page).findByText("Plan WS-9 D2, split it into D2a and D2b, and spawn the agents.")).toBeTruthy();
    const group = within(page).getByRole("region", { name: "Child agents" });
    expect(within(group).getAllByRole("button")).toHaveLength(3);
    expect(within(group).getByText("finished · not picked up")).toBeTruthy();
    expect(within(page).getByText(/From ws9-d1-broker \(child\) · finished · delivered at idle turn 13:42/)).toBeTruthy();
    expect(within(page).getByText("Live")).toBeTruthy();
    const rail = within(page).getByRole("complementary", { name: "Page details" });
    expect(within(rail).getByText("Results on this page")).toBeTruthy();
    expect(await within(rail).findByText("Embeds this page's plan.md block")).toBeTruthy();
  });
});

describe("85.15 Entering a subagent · same view, breadcrumbs back up (85.17 backlinks)", () => {
  it("opens a child with the same blocks and rail, result blocks with facts, and goes back up through the breadcrumbs", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} initialAgent="coordinator" />);
    const group = await screen.findByRole("region", { name: "Child agents" });
    fireEvent.click(within(group).getByRole("button", { name: /ws9-d1-broker/ }));
    const crumbs = await screen.findByRole("navigation", { name: "Breadcrumbs" });
    await waitFor(() => expect(within(crumbs).getByText("ws9-d1-broker").getAttribute("aria-current")).toBe("page"));
    expect(screen.getByText(/From coordinator \(parent\) · brief/)).toBeTruthy();
    const results = screen.getByRole("region", { name: "Results" });
    expect(within(results).getByText("63 passed · 0 failed · 41 s · vitest")).toBeTruthy();
    expect(within(results).getByText("Greptile 5/5")).toBeTruthy();
    expect(within(results).getByText("+412 −38 · 9 files")).toBeTruthy();
    expect(screen.getByText("Returned to coordinator at its idle turn · 10:01")).toBeTruthy();
    const rail = screen.getByRole("complementary", { name: "Page details" });
    expect(within(rail).getByText("Approvals sync here, parent, and Needs you.")).toBeTruthy();
    expect(await within(rail).findByText("Live embed of the PR result")).toBeTruthy();
    fireEvent.click(within(crumbs).getByRole("button", { name: "coordinator" }));
    expect(await screen.findByRole("region", { name: "Child agents" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("navigation", { name: "Breadcrumbs" })).getByRole("button", { name: "Studio v2 launch" }));
    expect(await screen.findByTestId("mission-board")).toBeTruthy();
  });
});

describe("85.16 @-mention picker · agents, their results, Brain notes, files", () => {
  it("groups targets, inserts the picked ref and sends it with the message", async () => {
    const fixture = createMissionFixtureClient({ now });
    const send = vi.spyOn(fixture.pages, "send");
    render(<MissionControlApp client={fixture} initialAgent="coordinator" />);
    const box = await screen.findByRole("textbox", { name: "Message the agent" });
    fireEvent.change(box, { target: { value: "Compare @" } });
    const picker = await screen.findByRole("listbox", { name: "Mention" });
    expect(within(picker).getByRole("group", { name: "Results" })).toBeTruthy();
    expect(within(picker).getByRole("group", { name: "Agents" })).toBeTruthy();
    expect(within(picker).getByText("[[WS-9 plan]]")).toBeTruthy();
    expect(within(picker).getByText(/up to 8 KB · owner only/)).toBeTruthy();
    fireEvent.keyDown(box, { key: "Enter" });
    expect((box as HTMLTextAreaElement).value).toBe("Compare @ws9-d1-broker/result ");
    fireEvent.change(box, { target: { value: `${(box as HTMLTextAreaElement).value}with D2a` } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({
      lineageId: "coordinator", text: "Compare @ws9-d1-broker/result with D2a", refs: [{ lineageId: "ws9-d1-broker", blockId: "b-br-8" }],
    })));
  });

  // Faults: a deleted mention still sent as a reference; typing during a send erased when it finishes.
  it("drops references whose token was deleted and locks the draft while sending", async () => {
    const fixture = createMissionFixtureClient({ now });
    let finish: (value: { sent: true; blockId: string }) => void = () => undefined;
    const send = vi.spyOn(fixture.pages, "send").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    render(<MissionControlApp client={fixture} initialAgent="coordinator" />);
    const box = await screen.findByRole("textbox", { name: "Message the agent" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "@" } });
    await screen.findByRole("listbox", { name: "Mention" });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.change(box, { target: { value: "Something else entirely" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ refs: [] })));
    expect(box.readOnly).toBe(true);
    finish({ sent: true, blockId: "b-x" });
    await waitFor(() => expect(box.readOnly).toBe(false));
  });
});
