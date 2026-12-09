// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { FreeComputerAsleep, StarterActiveBanner, StarterReceipt } from "../../packages/ui/src/billing/FreeComputerPlanFrames";

it("keeps waking free and routes the paid action to Starter", () => {
  const wake = vi.fn();
  const checkout = vi.fn();
  render(<FreeComputerAsleep idleMinutes={90} starter={{ monthlyUsd: 20, memoryGb: 4 }} onWake={wake} onCheckout={checkout} />);
  expect(screen.getByText(/90 minutes idle/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Wake up/ }));
  expect(wake).toHaveBeenCalledOnce();
  expect(checkout).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Keep it always on · $20/mo" }));
  expect(checkout).toHaveBeenCalledWith("matrix_starter");
});
it("omits unconfirmed receipt delivery and renewal dates from Starter confirmation", () => {
  const dismiss = vi.fn();
  render(<><StarterActiveBanner onManageBilling={vi.fn()} onDismiss={dismiss} />
    <StarterReceipt onOpenComputer={vi.fn()} onDismiss={dismiss} /></>);
  expect(screen.getByText("Starter active · always on")).toBeTruthy();
  expect(screen.queryByText(/receipt sent|renews/i)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss plan banner" }));
  expect(dismiss).toHaveBeenCalledOnce();
});
