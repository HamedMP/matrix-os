// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { provisioningStepsModel } from "@matrix-os/contracts/lifecycle";
import { ComputerReady, ProvisioningSteps } from "../../../packages/ui/src/billing/index.js";

afterEach(() => { cleanup(); vi.useRealTimers(); });

// Spec 2792 LC-8, Figma L4.3 (3183:123887) and L4.4 (3183:123970). User
// outcomes: the owner sees honest steps with time left, a stalled step with
// a way forward, then three doors. Faults caught: Retry offered where it
// could charge or break a running build, the ready pulse skipped.
const START = "2026-12-08T03:00:00.000Z";
describe("ProvisioningSteps", () => {
  it("shows steps and time left while on time", () => {
    render(<ProvisioningSteps model={provisioningStepsModel({ stage: "booting", startedAt: START, now: new Date(Date.parse(START) + 90_000) })} />);
    expect(screen.getByText("About 3 min left")).toBeTruthy();
    expect(screen.getByRole("list").querySelector('[aria-current="step"]')?.textContent).toContain("Installing Matrix");
  });

  it("offers Retry at a stalled step only when the host can retry", () => {
    const stalled = provisioningStepsModel({ stage: "creating_server", startedAt: START, now: new Date(Date.parse(START) + 11 * 60_000) });
    const { rerender } = render(<ProvisioningSteps model={stalled} />);
    expect(screen.getByRole("alert").textContent).toContain("Matrix keeps trying");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    const onRetry = vi.fn();
    rerender(<ProvisioningSteps model={stalled} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("ComputerReady", () => {
  it("settles for 70 ms before the pulse and opens the chosen door", () => {
    vi.useFakeTimers();
    const onDoor = vi.fn();
    const { container } = render(<ComputerReady onDoor={onDoor} />);
    expect(container.firstElementChild?.getAttribute("data-settled")).toBeNull();
    act(() => { vi.advanceTimersByTime(70); });
    expect(container.firstElementChild?.getAttribute("data-settled")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Open Desktop/ }));
    expect(onDoor).toHaveBeenCalledWith("desktop");
  });
});
