// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputerFullDialog } from "../../../packages/ui/src/billing/ComputerFullDialog.js";

afterEach(cleanup);

// Spec 2792 LC-24, Figma L13.4. User outcome: at the memory limit the owner
// can upgrade, run locally, keep the session queued or stop an idle one.
// Faults caught: a guessed session count or queue position, options shown
// that the host cannot perform.
const capacity = { memoryUsedMiB: 31_949, memoryTotalMiB: 32_768, source: "cgroup" as const, sessions: 7, idleSessions: [{ ref: "t1", label: "dev server", idleSince: "2026-12-08T01:00:00.000Z" }], observedAt: "2026-12-08T03:00:00.000Z" };

describe("ComputerFullDialog", () => {
  it("shows every way forward the host offers", () => {
    const onKeepQueued = vi.fn();
    render(<ComputerFullDialog computerLabel="Main computer" planLabel="Builder" capacity={capacity} queueAhead={1}
      nextPlan={{ label: "Max", memoryGb: 64, agentsEstimate: "about 25 agents", monthlyUsd: 200 }}
      onUpgrade={() => undefined} onRunHere={() => undefined} onStopIdle={() => undefined} onKeepQueued={onKeepQueued} onClose={() => undefined} />);
    expect(screen.getByText(/7 sessions use 31.2 of 32 GB/)).toBeTruthy();
    expect(screen.getByText("Starts when a session ends · 1 ahead")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Upgrade" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep queued" }));
    expect(onKeepQueued).toHaveBeenCalledTimes(1);
  });

  it("leaves out unknown counts and unavailable options", () => {
    render(<ComputerFullDialog computerLabel="Main computer" planLabel="Max" capacity={{ ...capacity, sessions: null, idleSessions: null }} queueAhead={null}
      onKeepQueued={() => undefined} onClose={() => undefined} />);
    expect(screen.getByText(/31.2 of 32 GB in use/)).toBeTruthy();
    expect(screen.getByText("Starts when a session ends")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Upgrade" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run here" })).toBeNull();
    expect(screen.queryByText(/idle/)).toBeNull();
  });
});
