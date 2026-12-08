// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StatusUsageSegment } from "../../../packages/ui/src/ai-usage/StatusUsageSegment.js";

afterEach(cleanup);

// Spec 2792 LC-17, Figma 11.2 (3077:27160). User outcome: today's spend sits
// in the status bar, hidden before any run, marked stale after 10 minutes,
// with a popover that opens AI usage. Faults caught: "$0.00" shown with no
// usage, a stale figure shown as fresh, a malformed answer rendered.
const NOW = new Date("2026-12-08T12:00:00.000Z");
const summary = (overrides: Record<string, unknown> = {}) => ({
  empty: false, todayMicroUsd: 41_500_000, last30MicroUsd: 812_000_000, sparkline: [1, 2, 3],
  byHarness: [{ harness: "codex", todayMicroUsd: 41_500_000, todayTokens: 10 }], observedAt: NOW.toISOString(), ...overrides,
});

describe("StatusUsageSegment", () => {
  it("is hidden before any run and for a malformed answer", async () => {
    const { container, rerender } = render(<StatusUsageSegment load={async () => summary({ empty: true, todayMicroUsd: 0 })} now={() => NOW} />);
    await act(async () => undefined);
    expect(container.textContent).toBe("");
    rerender(<StatusUsageSegment load={async () => ({ nonsense: true })} now={() => NOW} />);
    await act(async () => undefined);
    expect(container.textContent).toBe("");
  });

  it("shows today's spend and opens the popover with Open AI usage", async () => {
    const onOpenUsage = vi.fn();
    render(<StatusUsageSegment load={async () => summary()} onOpenUsage={onOpenUsage} now={() => NOW} />);
    const button = await screen.findByRole("button", { name: /AI spend today \$41\.50/ });
    fireEvent.click(button);
    expect(screen.getByRole("dialog", { name: "AI spend today" }).textContent).toContain("$812.00");
    expect(screen.getByText("Codex")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open AI usage" }));
    expect(onOpenUsage).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("marks a value older than 10 minutes as stale", async () => {
    render(<StatusUsageSegment load={async () => summary()} now={() => new Date(NOW.getTime() + 11 * 60_000)} />);
    expect((await screen.findByRole("button")).getAttribute("aria-label")).toContain("may be out of date");
  });
});
