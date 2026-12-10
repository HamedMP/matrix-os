// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MissionControlApp, addRef, createMissionFixtureClient, liveRefs, mentionToken } from "../../../packages/ui/src/mission-control/index.js";
import { BlockView, EmbedBlock } from "../../../packages/ui/src/mission-control/AgentBlocks.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("composer and breadcrumb review fixes (Greptile #4269)", () => {
  const two = [
    { kind: "result" as const, lineageId: "ws9-d1-broker", blockId: "b-br-8", label: "ws9-d1-broker/result · PR #4201", detail: "pull request", archived: false },
    { kind: "result" as const, lineageId: "ws9-d1-broker", blockId: "b-br-7", label: "ws9-d1-broker/result · Shared-browser suite", detail: "test run", archived: false },
  ];

  // Fault: two results of one agent share a token, so deleting one still sends both.
  it("gives each result its own token and sends only mentions left in full", () => {
    expect(mentionToken(two[0]!)).not.toBe(mentionToken(two[1]!));
    const text = `Compare @${mentionToken(two[1]!)} only`;
    expect(liveRefs(text, two)).toEqual([two[1]]);
    expect(liveRefs(`@${mentionToken(two[0]!)}x`, two)).toEqual([]);
  });

  // Fault: deleted mentions use up the eight-reference limit, so a new mention loses its content.
  it("frees the limit from deleted mentions before adding one, and refuses past it", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ ...two[0]!, blockId: `b-x-${i}` }));
    const next = { ...two[0]!, blockId: "b-x-9" };
    expect(addRef("no tokens left", many, next)).toEqual([next]);
    const full = many.map((ref) => `@${mentionToken(ref)}`).join(" ");
    expect(addRef(full, many, next)).toBeNull();
  });

  // Fault: a lost reply makes a retry send the same message twice under a new id.
  it("retries a failed send with the same request id", async () => {
    const fixture = createMissionFixtureClient({ now });
    const send = vi.spyOn(fixture.pages, "send").mockRejectedValueOnce(new Error("network"));
    render(<MissionControlApp client={fixture} initialAgent="coordinator" />);
    const box = await screen.findByRole("textbox", { name: "Message the agent" });
    fireEvent.change(box, { target: { value: "Status?" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByText("Not sent. Try again.")).toBeTruthy();
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]![0].clientRequestId).toBe(send.mock.calls[0]![0].clientRequestId);
  });

  it("locks the mention button and picker while sending", async () => {
    const fixture = createMissionFixtureClient({ now });
    vi.spyOn(fixture.pages, "send").mockReturnValue(new Promise(() => undefined));
    render(<MissionControlApp client={fixture} initialAgent="coordinator" />);
    const box = await screen.findByRole("textbox", { name: "Message the agent" });
    fireEvent.change(box, { target: { value: "Hi" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect((screen.getByRole("button", { name: "Mention" }) as HTMLButtonElement).disabled).toBe(true));
  });

  // Fault: Enter during a new search picks a result from the previous query.
  it("never picks a result from the previous query", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} initialAgent="coordinator" />);
    const box = await screen.findByRole("textbox", { name: "Message the agent" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "@ws9" } });
    await screen.findByRole("listbox", { name: "Mention" });
    fireEvent.change(box, { target: { value: "@brain" } });
    expect(screen.queryByRole("listbox", { name: "Mention" })).toBeNull();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).not.toContain("ws9-d1-broker");
  });

  // Fault: the first ancestor crumb always went to the Board.
  it("opens ancestor agents from their crumbs and goes to the Board from its own crumb", async () => {
    const fixture = createMissionFixtureClient({ now });
    const original = fixture.pages.get;
    vi.spyOn(fixture.pages, "get").mockImplementation(async (input, options) => {
      const page = await original(input, options);
      // The gateway returns ancestors then the agent, no program crumb.
      return { ...page, breadcrumbs: page.breadcrumbs.filter((crumb) => crumb.harness !== null) };
    });
    render(<MissionControlApp client={fixture} initialAgent="ws9-d1-broker" />);
    const crumbs = await screen.findByRole("navigation", { name: "Breadcrumbs" });
    fireEvent.click(await within(crumbs).findByRole("button", { name: "coordinator" }));
    expect(await screen.findByRole("region", { name: "Child agents" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("navigation", { name: "Breadcrumbs" })).getByRole("button", { name: "Board" }));
    expect(await screen.findByTestId("mission-board")).toBeTruthy();
  });
});

describe("agent page re-review N-1", () => {
  // Fault: a large page slower than the poll is aborted on every tick and never shows.
  it("lets a page load slower than the interval finish", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fixture = createMissionFixtureClient({ now });
    const page = await fixture.pages.get({ lineageId: "coordinator" });
    vi.spyOn(fixture.pages, "get").mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(page), 8_000)));
    render(<MissionControlApp client={fixture} initialAgent="coordinator" />);
    for (let i = 0; i < 20; i += 1) await act(async () => { vi.advanceTimersByTime(1_000); });
    expect(await screen.findByText("Plan WS-9 D2, split it into D2a and D2b, and spawn the agents.")).toBeTruthy();
  });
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
    // Figma 85.17: "Live embed · from <agent> · updated …" with an Open source action that opens the source agent.
    const embed = within(page).getByRole("article", { name: "Embed from ws9-d1-broker" });
    expect(within(embed).getByText("Live embed")).toBeTruthy();
    expect(within(embed).getByText(/^from ws9-d1-broker · updated /)).toBeTruthy();
    expect(within(embed).getByRole("button", { name: "Open source" })).toBeTruthy();
    const rail = within(page).getByRole("complementary", { name: "Page details" });
    expect(within(rail).getByText("Results on this page")).toBeTruthy();
    expect(await within(rail).findByText("Embeds this page's plan.md block")).toBeTruthy();
  });
});

describe("85.14 / 80.4 Child blocked on a permission · approve in the parent", () => {
  it("decides the child's pending approval from the parent page and shows the result", async () => {
    const client = createMissionFixtureClient({ now });
    const decide = vi.spyOn(client.activity, "decide");
    render(<MissionControlApp client={client} initialAgent="coordinator" />);
    const page = await screen.findByTestId("agent-page");
    const block = await within(page).findByRole("group", { name: "ws9-d2-runs wants to run pnpm install" });
    fireEvent.click(within(block).getByRole("button", { name: "Approve for this chat" }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith({ approvalId: "apr-runs-1", decision: "allow_session" }));
    expect(await within(block).findByText("Approved for this chat")).toBeTruthy();
    expect(within(block).queryByRole("button", { name: "Deny" })).toBeNull();
  });

  // Fault: the person approves without seeing the exact command or where it runs (Figma 85.16/85.18).
  it("shows the exact command, whole and unredacted from replay, and where it runs; a title-only block has no code box", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} initialAgent="coordinator" />);
    const page = await screen.findByTestId("agent-page");
    const block = await within(page).findByRole("group", { name: "ws9-d2-runs wants to run pnpm install" });
    const code = within(block).getByText("pnpm install --frozen-lockfile");
    expect(code.tagName).toBe("PRE");
    expect(code.closest(".ph-no-capture")).toBe(code);
    expect(within(block).getByText("in matrix-os · Main computer")).toBeTruthy();
    cleanup();
    render(<BlockView onOpenAgent={vi.fn()} block={{ id: "b-a", position: "a1", revision: 0, createdAt: "2026-12-09T09:00:00.000Z", kind: "approval", approvalId: "apr-x", title: "x wants to run a command", state: "pending" }} />);
    expect(screen.getByRole("group", { name: "x wants to run a command" }).querySelector("pre")).toBeNull();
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
    fireEvent.click(within(screen.getByRole("navigation", { name: "Breadcrumbs" })).getByRole("button", { name: "Board" }));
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
    // Each result shows its own kind's icon (resultKind), like the result blocks: a PR vs a test run.
    const pr = within(picker).getByRole("option", { name: /PR #4201/ });
    const suite = within(picker).getByRole("option", { name: /Shared-browser suite/ });
    expect(pr.querySelector("svg")?.getAttribute("class")).toContain("git-pull-request");
    expect(suite.querySelector("svg")?.getAttribute("class")).toContain("list-checks");
    fireEvent.keyDown(box, { key: "Enter" });
    expect((box as HTMLTextAreaElement).value).toBe("Compare @ws9-d1-broker/result-br-8 ");
    fireEvent.change(box, { target: { value: `${(box as HTMLTextAreaElement).value}with D2a` } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({
      lineageId: "coordinator", text: "Compare @ws9-d1-broker/result-br-8 with D2a", refs: [{ lineageId: "ws9-d1-broker", blockId: "b-br-8" }],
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

describe("85.17 an archived copy says where its link goes", () => {
  it("labels the copy's action Open archived source and still opens the source agent", () => {
    const onOpenAgent = vi.fn();
    render(<EmbedBlock onOpenAgent={onOpenAgent} block={{
      id: "b-e", position: "a1", revision: 0, createdAt: "2026-12-09T09:12:00.000Z", kind: "embed",
      target: { lineageId: "spike-broker", label: "spike-broker", harness: "codex" }, blockId: "b-19c0", status: "copy",
      snapshot: "Old broker spike notes", lastSeenAt: "2026-12-09T09:12:00.000Z",
    }} />);
    expect(screen.queryByRole("button", { name: "Open source" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open archived source" }));
    expect(onOpenAgent).toHaveBeenCalledWith("spike-broker");
  });
});
