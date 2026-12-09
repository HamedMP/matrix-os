// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatPlanCard } from "../../../packages/ui/src/chat/ChatPlanCard.js";

afterEach(cleanup);

const steps = [
  "Reproduce the race with a 2 s close delay in a test",
  "Make reconnect wait for the close event, not a timer",
  "Add a regression test for attach after reconnect",
];

describe("Chat plan card (Figma 83.5 3246:202735)", () => {
  it("heads with Plan mode, title, step count and an optional estimate, then numbers the steps", () => {
    const view = render(<ChatPlanCard title="Reconnect fix" steps={steps} estimate="about 25 min" onApprove={vi.fn()} />);
    expect(screen.getByText("Plan mode")).toBeTruthy();
    expect(screen.getByText("Reconnect fix · 3 steps · about 25 min")).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(steps.map((step, index) => `${index + 1}${step}`));
    view.rerender(<ChatPlanCard title="Reconnect fix" steps={steps} onApprove={vi.fn()} />);
    expect(screen.getByText("Reconnect fix · 3 steps")).toBeTruthy();
  });

  it("approves, edits and keeps planning through the host's handlers", () => {
    const onApprove = vi.fn(); const onEdit = vi.fn(); const onKeepPlanning = vi.fn();
    render(<ChatPlanCard steps={steps} onApprove={onApprove} onEdit={onEdit} onKeepPlanning={onKeepPlanning} />);
    fireEvent.click(screen.getByRole("button", { name: /Approve plan/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit plan" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep planning" }));
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onKeepPlanning).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Approving switches to Act mode, same agent")).toBeTruthy();
  });

  it("says why approval is unavailable instead of approving", () => {
    const onApprove = vi.fn();
    render(<ChatPlanCard steps={steps} onApprove={onApprove} approveDisabledReason="Send or clear your draft first" />);
    const approve = screen.getByRole("button", { name: /Approve plan/ });
    expect(approve).toBeDisabled();
    expect(screen.getByText("Send or clear your draft first")).toBeTruthy();
  });

  it("renders the reply body when the plan isn't a numbered list", () => {
    render(<ChatPlanCard body={<p>Look at the socket first, then decide.</p>} onApprove={vi.fn()} />);
    expect(screen.getByText("Look at the socket first, then decide.")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.getByText("Plan mode")).toBeTruthy();
  });
});
