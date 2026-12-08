// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { MilestoneEvent } from "../../../packages/contracts/src/growth/index.js";
import { ActivationCelebration } from "../../../packages/ui/src/growth/ActivationCelebration.js";
import { deriveCelebration, formatDuration } from "../../../packages/ui/src/growth/celebration.js";
import type { GatewayGrowthClient } from "../../../packages/ui/src/growth/growth-client.js";

/**
 * 81.5 with the real derivation (spec 2793 R-ACT-4, R-ACT-5). Faults detected:
 * a celebration without a platform-confirmed first activation, showing again
 * after it was dismissed, an action offered for a surface that is not there,
 * and the line announced more than once.
 */
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => cleanup());

const ACTIVATION: MilestoneEvent = {
  milestone: "agent_task_completed", runRef: "main_tab-1-t1", harness: "opencode", firstTime: true, activated: true,
  occurredAt: "2026-12-08T09:00:00.000Z", confirmedAt: "2026-12-08T09:00:02.000Z", durationSeconds: 240,
};

function client(celebration: MilestoneEvent | null): GatewayGrowthClient & { acknowledgeCelebration: ReturnType<typeof vi.fn> } {
  return {
    getCelebration: vi.fn(async () => ({ celebration })),
    acknowledgeCelebration: vi.fn(async () => undefined),
    listMilestones: vi.fn(async () => ({ milestones: [], pending: 0 })),
  };
}

describe("deriveCelebration", () => {
  it("is null unless the event is the confirmed first activation", () => {
    expect(deriveCelebration(null)).toBeNull();
    expect(deriveCelebration({ ...ACTIVATION, activated: false })).toBeNull();
    expect(deriveCelebration({ ...ACTIVATION, firstTime: false })).toBeNull();
    expect(deriveCelebration(ACTIVATION)).toEqual({
      title: "Your agent finished its first task", line: "OpenCode finished a task in 4 minutes.", harnessLabel: "OpenCode",
    });
    expect(formatDuration(1)).toBe("1 second");
    expect(formatDuration(7_200)).toBe("2 hours");
  });
});

describe("ActivationCelebration (81.5)", () => {
  it("shows once for a confirmed activation, announces once, and acknowledges on close", async () => {
    const c = client(ACTIVATION);
    render(<ActivationCelebration client={c} onBiggerTask={vi.fn()} />);
    expect(await screen.findByText("Your agent finished its first task")).toBeInTheDocument();
    // The dialog opens in an effect; its contents are only in the accessibility tree once it is open.
    expect(await screen.findAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("OpenCode finished a task in 4 minutes.");
    fireEvent.click(screen.getByRole("button", { name: /Give it a bigger task/ }));
    expect(c.acknowledgeCelebration).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText("Your agent finished its first task")).not.toBeInTheDocument());
  });

  it("shows nothing while there is no confirmed activation", async () => {
    const c = client(null);
    render(<ActivationCelebration client={c} pollMs={60_000} />);
    await waitFor(() => expect(c.getCelebration).toHaveBeenCalled());
    expect(screen.queryByTestId("growth-activation-celebration")).not.toBeInTheDocument();
  });

  it("hides actions whose surfaces are not available (hatch while WS-6 is off, share before C1)", async () => {
    render(<ActivationCelebration client={client(ACTIVATION)} onBiggerTask={vi.fn()} />);
    await screen.findByText("Your agent finished its first task");
    expect(screen.queryByRole("button", { name: /Hatch a rabbit/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Share what it did/ })).not.toBeInTheDocument();
  });

  it("stays hidden when the platform is unreachable", async () => {
    const c: GatewayGrowthClient = { ...client(null), getCelebration: vi.fn(async () => { throw new Error("offline"); }) };
    render(<ActivationCelebration client={c} pollMs={60_000} />);
    await waitFor(() => expect(c.getCelebration).toHaveBeenCalled());
    expect(screen.queryByTestId("growth-activation-celebration")).not.toBeInTheDocument();
  });
});
