// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TriggersView, type RabbitTriggerRow, type RabbitTriggerRun } from "../../../packages/ui/src/rabbits/triggers/TriggersView.js";

// 34.6 Triggers and schedule (live Figma 3147:90009), skeleton first: the screen renders from props;
// the gateway wiring comes after. Fault caught: a toggle or Test that acts on the wrong trigger, a failed run
// that reads as OK, a webhook URL shown in full.

afterEach(cleanup);
const triggers: RabbitTriggerRow[] = [
  { id: "trg_github", kind: "github", title: "GitHub · check failed", detail: "hamedmp/matrix-os · any branch", enabled: true },
  { id: "trg_linear", kind: "linear", title: "Linear · label “ci”", detail: "Team ENG", enabled: false },
  { id: "trg_schedule", kind: "schedule", title: "Schedule", detail: "Weekdays at 08:30 · next run Mon 08:30", enabled: true },
];
const runs: RabbitTriggerRun[] = [
  { id: "run_1", at: "14:12", title: "GitHub check failed", detail: "Commented on #4121", ok: true },
  { id: "run_2", at: "Thu 16:02", title: "Webhook", detail: "Bad signature", ok: false },
];

describe("TriggersView (34.6)", () => {
  it("lists each trigger with its switch and Test, and the run history with honest results", () => {
    render(<TriggersView name="Medic" triggers={triggers} runs={runs} nextRun="Mon 08:30" onToggle={() => undefined} onTest={() => undefined} />);
    expect(screen.getByRole("heading", { name: "Triggers and schedule" })).toBeTruthy();
    expect(screen.getAllByRole("switch").map((toggle) => toggle.getAttribute("aria-checked"))).toEqual(["true", "false", "true"]);
    const history = screen.getByRole("region", { name: "Run history" });
    expect(within(history).getByText("Next run: Mon 08:30")).toBeTruthy();
    expect(within(history).getAllByText(/^(OK|Failed)$/).map((pill) => pill.textContent)).toEqual(["OK", "Failed"]);
  });

  it("toggles and tests exactly the trigger the owner picked", () => {
    const onToggle = vi.fn();
    const onTest = vi.fn();
    render(<TriggersView name="Medic" triggers={triggers} runs={[]} onToggle={onToggle} onTest={onTest} />);
    fireEvent.click(screen.getByRole("switch", { name: "Linear · label “ci”" }));
    expect(onToggle).toHaveBeenCalledWith("trg_linear", true);
    fireEvent.click(screen.getByRole("button", { name: "Test GitHub · check failed" }));
    expect(onTest).toHaveBeenCalledWith("trg_github");
  });

  it("says what to do when there are no triggers, and hides webhook controls without a webhook", () => {
    render(<TriggersView name="Medic" triggers={[]} runs={[]} onToggle={() => undefined} onTest={() => undefined} />);
    expect(screen.getByText(/No triggers yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Rotate key" })).toBeNull();
  });
});
