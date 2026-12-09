// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { FirstAgentCard } from "../../../packages/ui/src/growth/FirstAgentCard.js";
import type { GatewayGrowthClient } from "../../../packages/ui/src/growth/growth-client.js";

/**
 * 81.4 FirstAgentCard (spec 2793 R-FR-1..4). Faults detected: the card shown
 * when the computer says hidden, an example prompt that sends instead of
 * prefilling, a dismiss that silently reverts, and a double Start.
 */
afterEach(() => cleanup());

function client(overrides: Partial<GatewayGrowthClient> = {}): GatewayGrowthClient {
  return {
    getCelebration: vi.fn(), acknowledgeCelebration: vi.fn(), listMilestones: vi.fn(), reopenFirstRun: vi.fn(),
    getFirstRun: vi.fn(async () => ({ visible: true as const, sleepAfterMinutes: 360 })),
    dismissFirstRun: vi.fn(async () => undefined),
    startFirstRun: vi.fn(async () => ({ ref: { workspaceId: "main", tabId: "t1" } })),
    ...overrides,
  };
}

describe("FirstAgentCard (81.4)", () => {
  it("leads with OpenCode on Matrix AI and states the sleep threshold", async () => {
    render(<FirstAgentCard client={client()} />);
    expect(await screen.findByText("Start your first agent")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("OpenCode · Matrix AI");
    expect(screen.getByText(/until it sleeps after 6 hours idle/)).toBeInTheDocument();
  });

  it("renders nothing when the computer says hidden", async () => {
    const c = client({ getFirstRun: vi.fn(async () => ({ visible: false as const, reason: "activated" as const })) });
    render(<FirstAgentCard client={c} />);
    await waitFor(() => expect(c.getFirstRun).toHaveBeenCalled());
    expect(screen.queryByTestId("growth-first-agent-card")).not.toBeInTheDocument();
  });

  it("starts once with a pending state and hands the tab to the host", async () => {
    let resolve!: () => void;
    const startFirstRun = vi.fn(() => new Promise<{ ref: { workspaceId: string; tabId: string } }>((done) => {
      resolve = () => done({ ref: { workspaceId: "main", tabId: "t1" } });
    }));
    const onStarted = vi.fn();
    render(<FirstAgentCard client={client({ startFirstRun })} onStarted={onStarted} />);
    fireEvent.click(await screen.findByRole("button", { name: "Start OpenCode · Matrix AI" }));
    expect(screen.getByRole("button", { name: "Start OpenCode · Matrix AI" })).toHaveTextContent("Starting…");
    fireEvent.click(screen.getByRole("button", { name: "Start Codex" }));
    expect(startFirstRun).toHaveBeenCalledTimes(1);
    await act(async () => { resolve(); });
    expect(onStarted).toHaveBeenCalledWith({ ref: { workspaceId: "main", tabId: "t1" } }, "opencode");
  });

  it("prefills an example prompt and never sends it", async () => {
    const onPrefill = vi.fn();
    const c = client();
    render(<FirstAgentCard client={c} onPrefill={onPrefill} />);
    fireEvent.click(await screen.findByRole("button", { name: "“Make me a habit tracker app”" }));
    expect(onPrefill).toHaveBeenCalledWith("Make me a habit tracker app");
    expect(c.startFirstRun).not.toHaveBeenCalled();
  });

  it("hides at once on dismiss and comes back with an error when the computer refuses", async () => {
    const c = client({ dismissFirstRun: vi.fn(async () => { throw new Error("offline"); }) });
    render(<FirstAgentCard client={c} />);
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't hide this card");
    expect(screen.getByText("Start your first agent")).toBeInTheDocument();
  });
});
