// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MissionBoard, MissionControlApp, createMissionFixtureClient, type MissionFixtureOptions } from "../../../packages/ui/src/mission-control/index.js";
import { studioHost } from "../../../packages/ui/src/studio/registry/studio-host.js";

const NOW = new Date("2026-12-09T10:00:00.000Z");
const now = () => NOW;
const client = (options: MissionFixtureOptions = {}) => createMissionFixtureClient({ now, ...options });
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
  Element.prototype.scrollIntoView ??= vi.fn();
  Element.prototype.hasPointerCapture ??= vi.fn(() => false);
});
afterEach(cleanup);

async function openGoal(name: RegExp) {
  const rows = await screen.findAllByTestId("board-row");
  const row = rows.find((entry) => within(entry).queryByRole("button", { name }));
  fireEvent.click(within(row!).getByRole("button", { name }));
  return screen.findByTestId("goal-drawer");
}

describe("85.1 Board · program rows, stalls stand out", () => {
  it("opens a newly recorded goal without inventing agent work, and replays its request only once", async () => {
    const api = client();
    const input = {
      programId: "studio-v2", title: "Review the release", clientRequestId: "37e0b215-8272-4432-a055-eb9c7d68c664",
      computerIds: ["computer:primary", "computer:build-server"], agentMix: [{ harness: "codex" as const, count: 2 }],
      needsYouRouting: "parent" as const, stopAt: { budgetMinor: 1000, maxHours: 1 },
    };
    const first = await api.goals.create(input);
    expect(await api.goals.create(input)).toEqual(first);
    await expect(api.goals.create({ ...input, title: "Different release" })).rejects.toThrow("conflict");
    expect((await api.goals.list()).goals.filter(goal => goal.id === first.id)).toHaveLength(1);
    expect(await api.goals.get({ goalId: first.id })).toMatchObject({ goal: { agentCount: 0 }, plan: input, children: [], layers: [] });
  });
  it("shows the fleet strip, the program header, eight rows worst first and the hidden-goals footer", async () => {
    render(<MissionControlApp client={client()} now={NOW} />);
    const rows = await screen.findAllByTestId("board-row");
    expect(rows).toHaveLength(8);
    expect(within(rows[0]!).getByText("WS-11 Team & org")).toBeTruthy();
    expect(within(rows[0]!).getByText("spec · change")).toBeTruthy();
    expect(rows.filter((row) => row.getAttribute("data-tone") === "stalled")).toHaveLength(2);
    expect(screen.getByText("space · 17 goals · 41 agents on 3 computers")).toBeTruthy();
    expect(screen.getByText("17 goals across 3 computers")).toBeTruthy();
    const strip = await screen.findByTestId("fleet-strip");
    expect(within(strip).getByText("CPU 71% · RAM 66%")).toBeTruthy();
    expect(within(strip).getByText("Offline · 12m")).toBeTruthy();
    expect(within(strip).getByLabelText("Claude usage 35%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "+9 goals · 2 done" }));
    expect(screen.getAllByTestId("board-row")).toHaveLength(17);
  });

  it("opens a goal from anywhere on its row, with the needs-you pill in Last activity (85.1 chevron rows)", async () => {
    render(<MissionControlApp client={client()} now={NOW} />);
    const rows = await screen.findAllByTestId("board-row");
    const ws4 = rows.find((row) => within(row).queryByText("WS-4 Agents orchestration"))!;
    expect(within(ws4).getByText("1 needs you").closest("td")?.className).toContain("mc-last");
    expect(screen.queryByRole("columnheader", { name: "Needs you" })).toBeNull();
    const cell = within(ws4).getByText("2 P2");
    fireEvent.pointerDown(cell);
    fireEvent.click(cell);
    expect(await screen.findByTestId("goal-drawer")).toBeTruthy();
    // A second press on the same row's background closes it (toggle), instead of light dismiss + reopen.
    fireEvent.pointerDown(cell);
    fireEvent.click(cell);
    await waitFor(() => expect(screen.queryByTestId("goal-drawer")).toBeNull());
  });
});

describe("85.13 Board · stale GitHub data, an unreachable computer and an empty program", () => {
  it("dims stale GitHub cells with their age and never shows a stale CI as passing", async () => {
    render(<MissionControlApp client={client({ story: "stale" })} now={NOW} />);
    const rows = await screen.findAllByTestId("board-row");
    // Figma 85.13: one muted line "… · as of 14:02" and a stale banner with Retry above the table.
    expect(within(rows[0]!).getByText(/· as of \d{1,2}:\d{2}/)).toBeTruthy();
    expect(within(rows[0]!).queryByText(/^GitHub · /)).toBeNull();
    const banner = screen.getByRole("status", { name: "GitHub data is stale" });
    expect(within(banner).getByText(/GitHub stale \(\d{1,2}:\d{2}\)/)).toBeTruthy();
    fireEvent.click(within(banner).getByRole("button", { name: "Retry" }));
    expect(rows.some((row) => row.textContent?.includes("CI ✓"))).toBe(false);
    expect(screen.getByText("Connect GitHub")).toBeTruthy();
    const drawer = await openGoal(/WS-9/);
    expect(await within(drawer).findByText("5/5 · 1 finding")).toBeTruthy();
    expect(within(drawer).queryByText(/ready$/)).toBeNull();
  });

  // Fault: picking an empty program hides the only program picker.
  it("keeps the program picker above an empty program", () => {
    const program = { id: "p2", name: "Empty", goalCount: 0, agentCount: 0, computerCount: 0, counts: { on_track: 0, stalled: 0, needs_you: 0, failed: 0, done: 0 }, githubConnected: true };
    render(<MissionBoard data={{ programs: [program], program, goals: [], nextCursor: null }} onOpenGoal={vi.fn()} onProgram={vi.fn()} now={NOW} />);
    expect(screen.getByText('"Empty" has no goals yet')).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Program" })).toBeTruthy();
  });

  // Figma 85.13: the empty card names the space and offers Add a goal, plus New chat / New terminal when the host
  // provides them. It never advertises a CLI command that doesn't exist.
  it("offers Add a goal, and New chat / New terminal only when the host wires them", () => {
    const program = { id: "p2", name: "kiki launch", goalCount: 0, agentCount: 0, computerCount: 0, counts: { on_track: 0, stalled: 0, needs_you: 0, failed: 0, done: 0 }, githubConnected: true };
    const data = { programs: [program], program, goals: [], nextCursor: null };
    const onNewGoal = vi.fn(); const onNewChat = vi.fn(); const onNewTerminal = vi.fn();
    render(<MissionBoard data={data} onOpenGoal={vi.fn()} onProgram={vi.fn()} onNewGoal={onNewGoal} onNewChat={onNewChat} onNewTerminal={onNewTerminal} now={NOW} />);
    const card = screen.getByRole("region", { name: '"kiki launch" has no goals yet' });
    fireEvent.click(within(card).getByRole("button", { name: "Add a goal" }));
    fireEvent.click(within(card).getByRole("button", { name: "New chat" }));
    fireEvent.click(within(card).getByRole("button", { name: "New terminal" }));
    expect([onNewGoal, onNewChat, onNewTerminal].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
    expect(document.body.textContent).not.toContain("matrix agents goal add");
    cleanup();
    render(<MissionBoard data={{ ...data, program: null, programs: [] }} onOpenGoal={vi.fn()} onProgram={vi.fn()} now={NOW} />);
    expect(screen.getByText("Your Board has no goals yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New chat" })).toBeNull();
    expect(document.body.textContent).not.toContain("matrix agents goal add");
  });

  it("explains an empty program and keeps cached rows out of an error", async () => {
    render(<MissionControlApp client={client({ scenario: "empty" })} now={NOW} />);
    // With goals.create available, an empty Board starts the first goal instead of pointing at the CLI (93.8).
    expect(await screen.findByText("Your Board has no goals yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a goal" })).toBeTruthy();
    expect(screen.queryByTestId("fleet-strip")).toBeNull();
    cleanup();
    render(<MissionControlApp client={client({ scenario: "error" })} now={NOW} />);
    expect(await screen.findByText("Board unavailable")).toBeTruthy();
  });
});

describe("85.2 Board › goal opened", () => {
  it("shows the stall banner, layers with their state, findings, QA chips and the stalled agent, each with its source", async () => {
    const fixture = client();
    const send = vi.spyOn(fixture.pages, "send");
    render(<MissionControlApp client={fixture} now={NOW} />);
    const drawer = await openGoal(/WS-9/);
    expect(await within(drawer).findByText("Stalled 42m · ws9-d2-runs")).toBeTruthy();
    expect(within(drawer).getByText("Idle since 13:58 · Claude Max 96%.")).toBeTruthy();
    expect(within(drawer).getByText("5/5 · CI ✓ · ready")).toBeTruthy();
    expect(within(drawer).getByText("3/5 · 2 findings")).toBeTruthy();
    expect(within(drawer).getByText("not started")).toBeTruthy();
    expect(within(drawer).getByText("Open findings · 1 P1 · 2 P2")).toBeTruthy();
    expect(within(drawer).getByText("from GitHub · 2m ago")).toBeTruthy();
    expect(within(drawer).getByText("Web Desktop ✓")).toBeTruthy();
    expect(within(drawer).getByText("Mobile —")).toBeTruthy();
    expect(within(drawer).getByText("… no output for 42m")).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: "Nudge" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ lineageId: "ws9-d2-runs" })));
  });
});

describe("85.22 Goal › archive from a destroyed job computer", () => {
  it("lists what the archive kept and resumes it on another computer", async () => {
    const fixture = client({ story: "archive" });
    const resume = vi.spyOn(fixture.capacity, "resumeArchive");
    render(<MissionControlApp client={fixture} now={NOW} />);
    const drawer = await openGoal(/WS-9/);
    expect(await within(drawer).findByText("job-7 done · $0.27 / $2")).toBeTruthy();
    expect(within(drawer).getByText("7f3a1c.bundle · 3 branches")).toBeTruthy();
    expect(within(drawer).getByText("in Postgres")).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: "Resume on Main computer" }));
    await waitFor(() => expect(resume).toHaveBeenCalledWith(expect.objectContaining({ jobComputerId: "job-7", computerId: "computer:primary" })));
  });
});

describe("85.5 Fleet · usage left per provider, account and agent", () => {
  // Fault (WS-4, 85.13): an account source that never answered must not read as "No accounts yet".
  it("says Usage unavailable when the account source is missing, and No accounts yet only for an empty inventory", async () => {
    for (const [source, text, absent] of [["unavailable", "Usage unavailable", "No accounts yet"], ["ok", "No accounts yet", "Usage unavailable"]] as const) {
      const fixture = client({ story: "saturated" });
      const get = fixture.fleet.get.bind(fixture.fleet);
      vi.spyOn(fixture.fleet, "get").mockImplementation(async (request) => ({ ...(await get(request)), accounts: [], agents: [], limits: [], accountsSource: source }));
      render(<MissionControlApp client={fixture} now={NOW} />);
      fireEvent.click(await screen.findByRole("button", { name: "Open fleet" }));
      const drawer = await screen.findByTestId("fleet-drawer");
      expect(await within(drawer).findByText(new RegExp(`^${text}`))).toBeTruthy();
      expect(within(drawer).queryByText(new RegExp(`^${absent}`))).toBeNull();
      // An empty inventory links to where accounts are connected (review nit).
      if (source === "ok") {
        const openSettings = vi.spyOn(studioHost.host, "openSettings").mockImplementation(() => undefined);
        fireEvent.click(within(drawer).getByRole("button", { name: "Agents & providers" }));
        expect(openSettings).toHaveBeenCalledWith("agents-providers");
        openSettings.mockRestore();
      }
      cleanup();
    }
  });

  it("shows 5-hour and weekly windows, credit, per-agent share and a limit with Move", async () => {
    render(<MissionControlApp client={client({ story: "saturated" })} now={NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open fleet" }));
    const drawer = await screen.findByTestId("fleet-drawer");
    const max = await within(drawer).findByRole("listitem", { name: "Claude · Max · personal" });
    expect(within(max).getByText("92% · 48m")).toBeTruthy();
    expect(within(max).getByText("71% · Thu")).toBeTruthy();
    expect(within(max).getByText("3 agents · ux-pass 61%")).toBeTruthy();
    expect(within(drawer).getByText("no weekly")).toBeTruthy();
    expect(within(drawer).getByText("$4.20 / $10 left · fallback pool")).toBeTruthy();
    expect(within(drawer).getByText("61% · 1.2M tokens")).toBeTruthy();
    expect(within(drawer).getByText("Claude Max runs out in ~40m")).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: "Move 3 agents" }));
    expect(await screen.findByRole("dialog", { name: "Move 3 agents" })).toBeTruthy();
  });
});

describe("85.6 Move to another harness", () => {
  it("shows where the agent runs now, the targets with usage, what moves, and starts the recommended move", async () => {
    const fixture = client();
    const start = vi.spyOn(fixture.moves, "start");
    render(<MissionControlApp client={fixture} now={NOW} />);
    const drawer = await openGoal(/WS-9/);
    fireEvent.click(await within(drawer).findByRole("button", { name: "Move to Codex…" }));
    const dialog = await screen.findByRole("dialog", { name: "Move ws9-d2-runs" });
    expect(await within(dialog).findByText("96% used · resets 48m · paused")).toBeTruthy();
    expect(within(dialog).getByText("Almost out")).toBeTruthy();
    // Fault: an exhausted target is offered as movable.
    expect((within(dialog).getByRole("radio", { name: /Antigravity · Gemini/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByRole("radio", { name: /Codex · Pro/ }).getAttribute("aria-checked")).toBe("true");
    expect(within(dialog).getByText("Rules keep · open approvals re-asked")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("radio", { name: /Claude · Team seat/ }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Auto-move at limit (Hand off)" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move to Claude" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith(expect.objectContaining({ nodeIds: ["ws9-d2-runs"], to: { harness: "claude", accountId: "acct-claude-team" }, setPoolPolicyHandOff: true })));
  });
});

describe("85.7 Moving · progress, automatic hand-off and a failed move", () => {
  it("shows step progress with Cancel, the failed move with nothing moved, and the auto hand-off with Undo", async () => {
    const fixture = client();
    const cancel = vi.spyOn(fixture.moves, "cancel");
    render(<MissionControlApp client={fixture} now={NOW} initialTab="running" />);
    const moving = await screen.findByRole("article", { name: "ws9-d2-runs moving" });
    expect(within(moving).getByText("ws9-d2-runs · moving to Codex · Pro")).toBeTruthy();
    expect(within(moving).getByText("0:41")).toBeTruthy();
    expect(within(moving).getByText("Summary written (1.8 KB)")).toBeTruthy();
    const failed = screen.getByRole("article", { name: "ws9-docs move failed" });
    expect(within(failed).getByText("Codex signed out on build-server. Nothing moved.")).toBeTruthy();
    expect(within(failed).getByRole("button", { name: "Keep on Claude" })).toBeTruthy();
    expect(within(screen.getByRole("article", { name: "ux-pass moved" })).getByText(/Auto hand-off at .* limit · Undo \(10m\)\./)).toBeTruthy();
    fireEvent.click(within(moving).getByRole("button", { name: "Cancel move" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith({ moveId: "move-1", baseRevision: 2 }));
  });
});

describe("85.10 Machine load · a saturated computer queues heavy jobs", () => {
  it("lists queued jobs with Run on (spawns only) and keeps Start anyway inside the slot limit", async () => {
    render(<MissionControlApp client={client({ story: "saturated" })} now={NOW} initialTab="running" />);
    const queue = await screen.findByTestId("heavy-queue");
    expect(within(queue).getByText("build-server saturated · 3 queued")).toBeTruthy();
    expect(within(queue).getByText("CPU 98% (4m) · RAM 94% · heavy jobs queued.")).toBeTruthy();
    expect(within(queue).getAllByRole("button", { name: "Run on Main computer" })).toHaveLength(1);
    fireEvent.click(within(queue).getAllByRole("button", { name: "Start anyway" })[0]!);
    await waitFor(() => expect(within(screen.getByTestId("heavy-queue")).getAllByRole("button", { name: "Start anyway" })).toHaveLength(2));
    fireEvent.click(within(screen.getByTestId("heavy-queue")).getAllByRole("button", { name: "Start anyway" })[0]!);
    // Fault: Start anyway runs past the computer's slot limit.
    expect(await screen.findByText("Every slot on this computer is busy. It stays queued.")).toBeTruthy();
  });
});

describe("85.19 Board › placement plan and 85.21 temporary job computer", () => {
  it("places jobs by headroom, queues or asks for capacity, and shows the retention contract before creating", async () => {
    const fixture = client({ story: "placement" });
    const create = vi.spyOn(fixture.capacity, "createJobComputer");
    render(<MissionControlApp client={fixture} now={NOW} />);
    const plan = await screen.findByTestId("placement-plan");
    expect(within(plan).getByText("Placement plan · WS-9 D2")).toBeTruthy();
    expect(within(plan).getByText("Queued · #1 · ~12 min")).toBeTruthy();
    expect(within(plan).getByText("Needs capacity")).toBeTruthy();
    expect(within(plan).getByText("Compute budget: $31 / $50 left")).toBeTruthy();
    expect(within(plan).getByText("Spending requires approval.")).toBeTruthy();
    fireEvent.click(within(plan).getByRole("button", { name: "Review job computer…" }));
    const dialog = await screen.findByTestId("job-computer-dialog");
    expect(await within(dialog).findByText("16 GB · 8 vCPU")).toBeTruthy();
    expect(within(dialog).getByText("$2 for this job")).toBeTruthy();
    expect(within(dialog).getByText("never archived")).toBeTruthy();
    expect(within(dialog).getByText("Save yourself: downloads & files outside worktree.")).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    // Fault: a quote from another request priced and approved for this one.
    const quote = vi.spyOn(fixture.capacity, "quoteJobComputer").mockResolvedValueOnce({ ...(await fixture.capacity.quoteJobComputer({ goalId: "ws9", jobLabel: "ws9-race" })), jobLabel: "other-job" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(plan).getByRole("button", { name: "Review job computer…" }));
    await waitFor(() => expect(quote).toHaveBeenCalled());
    expect((screen.getByRole("button", { name: "Approve and create" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(plan).getByRole("button", { name: "Review job computer…" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Approve and create" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Approve and create" }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ quoteId: "quote-1" })));
  });
});

it("reviews and approves the exact stored plan revision through the human client", async () => {
  const { GoalDrawer } = await import("../../../packages/ui/src/mission-control/GoalDrawer.js");
  const api = client();
  const goal = await api.goals.create({ programId: "studio-v2", title: "Verify checkout", computerIds: ["computer:build-server"], plannedLayers: 1,
    agentMix: [{ harness: "codex", count: 2 }], needsYouRouting: "inbox", stopAt: { budgetMinor: 125, maxHours: 2 },
    clientRequestId: "bc4e007c-8e56-4a05-8ad6-cfa72c924546" });
  const approve = vi.fn().mockResolvedValue({ approved: true, revision: goal.revision });
  const pause = vi.fn().mockResolvedValue({ paused: true });
  const human = { ...api, goals: { ...api.goals, get: async (...args: Parameters<typeof api.goals.get>) => ({
    ...await api.goals.get(...args), orchestration: { state: "awaiting_approval" as const, allPaused: false },
  }) }, conductor: { approve, pauseAll: pause } };
  render(<GoalDrawer client={human} goalId={goal.id} onOpenAgent={vi.fn()} onMove={vi.fn()} onClose={vi.fn()} />);
  expect(await screen.findByText("2 × Codex")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Token limit"), { target: { value: "500" } });
  fireEvent.click(screen.getByRole("button", { name: "Approve plan" }));
  await waitFor(() => expect(approve).toHaveBeenCalledWith({ goalId: goal.id, revision: goal.revision, tokenCap: 500, costMinor: 125 }));
  fireEvent.click(screen.getByRole("button", { name: "Pause all goals" }));
  expect(pause).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Confirm pause" }));
  await waitFor(() => expect(pause).toHaveBeenCalledWith({ paused: true }));
});

// Referee (85.2): the plan block shows only when the owner has to act on it; otherwise the drawer is Figma's
// header, spec, layers, findings, QA and agents. "No spec linked" is prose, not a path.
it("shows the plan only while it needs the owner, and writes 'No spec linked' in body text", async () => {
  const { GoalDrawer } = await import("../../../packages/ui/src/mission-control/GoalDrawer.js");
  const api = client();
  const goal = await api.goals.create({ programId: "studio-v2", title: "Quiet plan", computerIds: ["computer:build-server"],
    agentMix: [{ harness: "codex", count: 1 }], needsYouRouting: "inbox", stopAt: { budgetMinor: 125, maxHours: 2 },
    clientRequestId: "0f8d5a3e-2b7c-4c1e-9a6d-3e5f7a9b1c2d" });
  for (const [state, shown] of [[undefined, false], ["approved", false], ["awaiting_approval", true], ["paused", true]] as const) {
    const human = { ...api, goals: { ...api.goals, get: async (...args: Parameters<typeof api.goals.get>) => ({
      ...await api.goals.get(...args), ...(state ? { orchestration: { state, allPaused: false } } : {}),
    }) } };
    render(<GoalDrawer client={human} goalId={goal.id} onOpenAgent={vi.fn()} onMove={vi.fn()} onClose={vi.fn()} />);
    const spec = await screen.findByText("No spec linked");
    expect(spec.className).not.toContain("sx-mono");
    // The job computer is chosen from the 85.19 capacity suggestion (CJ-4), not from every goal's drawer.
    expect(screen.queryByRole("button", { name: "Review job computer…" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Orchestration plan" }) !== null).toBe(shown);
    cleanup();
  }
  // Review P2: while a goal runs (approved), the plan details hide but Pause all goals stays, with its confirm.
  const pauseAll = vi.fn().mockResolvedValue({ paused: true });
  const running = { ...api, conductor: { approve: vi.fn(), pauseAll }, goals: { ...api.goals, get: async (...args: Parameters<typeof api.goals.get>) => ({
    ...await api.goals.get(...args), orchestration: { state: "approved" as const, allPaused: false },
  }) } };
  render(<GoalDrawer client={running} goalId={goal.id} onOpenAgent={vi.fn()} onMove={vi.fn()} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Pause all goals" }));
  expect(screen.queryByText("1 × Codex")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Confirm pause" }));
  await waitFor(() => expect(pauseAll).toHaveBeenCalledWith({ paused: true }));
});

// 85.2: the Spec row opens the file on the computer the plan recorded; a goal without a plan can't prove where it is.
it("opens the linked spec on its plan's computer, and offers no Open without a plan", async () => {
  const { GoalDrawer } = await import("../../../packages/ui/src/mission-control/GoalDrawer.js");
  const api = client();
  const goal = await api.goals.create({ programId: "studio-v2", title: "Spec linked", computerIds: ["computer:build-server"],
    agentMix: [{ harness: "codex", count: 1 }], needsYouRouting: "inbox", stopAt: { budgetMinor: 125, maxHours: 2 },
    specPath: "specs/2787-desktop-files-browser/spec.md", specComputerId: "computer:build-server",
    clientRequestId: "5e2c7a1b-8d4f-4b3a-9c6e-1f2a3b4c5d6e" });
  const openFile = vi.spyOn(studioHost.host, "openFile").mockImplementation(() => undefined);
  render(<GoalDrawer client={api} goalId={goal.id} onOpenAgent={vi.fn()} onMove={vi.fn()} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open spec" }));
  expect(openFile).toHaveBeenCalledWith("computer:build-server", "specs/2787-desktop-files-browser/spec.md");
  cleanup();
  const imported = { ...api, goals: { ...api.goals, get: async (...args: Parameters<typeof api.goals.get>) => ({ ...await api.goals.get(...args), plan: null }) } };
  render(<GoalDrawer client={imported} goalId={goal.id} onOpenAgent={vi.fn()} onMove={vi.fn()} onClose={vi.fn()} />);
  expect(await screen.findByText("specs/2787-desktop-files-browser/spec.md")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open spec" })).toBeNull();
  openFile.mockRestore();
});

it("requires a human spend limit when unset and hides approval when conductor status is unavailable", async () => {
  const { GoalPlan } = await import("../../../packages/ui/src/mission-control/GoalPlan.js");
  const api = client();
  const goal = await api.goals.create({ programId: "studio-v2", title: "Investigate flaky tests", computerIds: ["computer:build-server"],
    agentMix: [{ harness: "agy", count: 1 }], needsYouRouting: "parent", stopAt: { budgetMinor: null, maxHours: null },
    clientRequestId: "76bb6821-a567-4eaf-9b96-fac80d479f6a" });
  const detail = await api.goals.get({ goalId: goal.id });
  const approve = vi.fn().mockResolvedValue({ approved: true, revision: goal.revision });
  const human = { ...api, conductor: { approve, pauseAll: vi.fn() } };
  const shared = { client: human, reload: vi.fn(), computers: [{ computerId: "computer:build-server", name: "Build server" }] };
  const view = render(<GoalPlan detail={detail} {...shared} />);
  expect(screen.queryByRole("button", { name: "Approve plan" })).toBeNull();
  view.rerender(<GoalPlan detail={{ ...detail, orchestration: { state: "awaiting_approval", allPaused: false } }} {...shared} />);
  expect(screen.getByText("1 × Antigravity")).toBeTruthy();
  expect(screen.getByText(/Build server/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Token limit"), { target: { value: "500" } });
  expect((screen.getByRole("button", { name: "Approve plan" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Spend limit (USD)"), { target: { value: "2.50" } });
  fireEvent.click(screen.getByRole("button", { name: "Approve plan" }));
  await waitFor(() => expect(approve).toHaveBeenCalledWith({ goalId: goal.id, revision: goal.revision, tokenCap: 500, costMinor: 250 }));
});
