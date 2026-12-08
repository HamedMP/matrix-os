// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Race } from "@matrix-os/contracts/agents-orchestration";
import { ComparisonBar } from "../../../packages/ui/src/agents/ComparisonBar";
import { RaceView } from "../../../packages/ui/src/agents/RaceView";
import { RaceLauncher } from "../../../packages/ui/src/agents/RaceLauncher";
import { RacesTab } from "../../../packages/ui/src/agents/RacesTab";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service";
import { createAgentsTestDb, OWNER } from "../../gateway/agents/support";
import { gatewayTransport } from "./support";

HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };

const NULL_METRICS = { timeMs: null, costUsd: null, tokens: null, testsPassed: null, testsTotal: null, filesChanged: null, additions: null, deletions: null };
function race(entries: Array<Partial<Race["entries"][number]>>): Race {
  return {
    id: "00000000-0000-4000-8000-0000000000aa", projectId: "site", task: "faster sidebar", baseRef: "main", baseCommit: null, testCommand: null,
    state: "running", winnerEntryId: null, revision: 1, createdAt: "2026-12-08T03:00:00.000Z",
    entries: entries.map((entry, index) => ({
      id: `00000000-0000-4000-8000-00000000000${index}`, harness: "claude", model: null, branch: `race/000000/claude-${index}`, nodeId: null,
      workspaceId: "w1", tabId: `t${index}`, state: "running", failure: null, metrics: NULL_METRICS, ...entry,
    })),
  };
}

describe("race UI (5.3b, 5.3e)", () => {
  afterEach(cleanup);

  it("shows — for every unknown metric, never 0", () => {
    render(<ComparisonBar metrics={NULL_METRICS} />);
    expect(screen.getByTestId("comparison-bar").textContent).toBe("time—cost—tokens—tests—files—diff—");
  });

  it("highlights the best time only when two racers have one", () => {
    const { rerender } = render(<RaceView race={race([{ metrics: { ...NULL_METRICS, timeMs: 5_000 } }, {}])} onOpenEntry={vi.fn()} />);
    expect(within(screen.getAllByTestId("race-pane")[0]!).getByText("5s")).not.toHaveStyle({ fontWeight: "600" });
    rerender(<RaceView race={race([{ metrics: { ...NULL_METRICS, timeMs: 5_000 } }, { metrics: { ...NULL_METRICS, timeMs: 9_000 } }])} onOpenEntry={vi.fn()} />);
    expect(within(screen.getAllByTestId("race-pane")[0]!).getByText("5s")).toHaveStyle({ fontWeight: "600" });
  });

  it("names why a racer failed and still shows the others", () => {
    render(<RaceView race={race([{ state: "failed", failure: "worktree", workspaceId: null, tabId: null }, {}])} onOpenEntry={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Failed · worktree could not be created");
    expect(screen.getAllByRole("button", { name: "Open pane" })).toHaveLength(1);
  });
});

describe("race launcher and tab (real client, routes, services)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    let tab = 0;
    const runner: SpawnRunner = { async run(input) { tab += 1; const ref = { workspaceId: "w1", tabId: `r${tab}` }; input.onStarted?.({ ref, tab: { name: input.name } }); return { ref }; } };
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", watchdogAutostart: false,
      worktrees: { create: async (input) => ({ ok: true, id: "wt_aaaaaaaaaaaa", path: `/home/matrix/wt/${input.branch.replaceAll("/", "-")}` }) },
      git: { headCommit: async () => "b".repeat(40), numstat: async () => ({ files: 2, additions: 10, deletions: 3 }) },
    });
  });
  afterEach(async () => {
    cleanup();
    await services.close();
    await fixture.close();
  });

  it("starts a race of two to four agents and the Races tab shows its panes", async () => {
    const client = createAgentsClient(gatewayTransport(services));
    const onStarted = vi.fn();
    render(<RaceLauncher open onClose={vi.fn()} client={client} onStarted={onStarted} />);
    fireEvent.change(screen.getByPlaceholderText(/Make the sidebar/), { target: { value: "speed up the sidebar" } });
    fireEvent.change(screen.getByPlaceholderText("matrix-os"), { target: { value: "site" } });
    fireEvent.click(screen.getByRole("button", { name: "Codex" }));
    fireEvent.click(screen.getByTestId("race-start"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Pick at least two agents");
    fireEvent.click(screen.getByRole("button", { name: "OpenCode" }));
    fireEvent.click(screen.getByTestId("race-start"));
    await waitFor(() => expect(onStarted).toHaveBeenCalled());
    cleanup();
    render(<RacesTab client={client} version={1} onOpenEntry={vi.fn()} onNewRace={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId("race-pane")).toHaveLength(2));
    expect(screen.getAllByTestId("comparison-bar")[0]).toHaveTextContent("+10 −3");
  });
});
