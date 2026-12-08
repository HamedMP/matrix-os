// @vitest-environment jsdom
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PlanModeControl } from "../../../packages/ui/src/chat/composer/PlanModeControl.js";
import { nextPlanInteractionMode, planAwaitingApproval, planModeSupported, PLAN_MODE_SENTENCE } from "../../../packages/ui/src/chat/composer/plan-mode.js";

afterEach(cleanup);

function Composer({ supported = true, canApprove = false, draft = "", onApprove = vi.fn() }) {
  const [mode, setMode] = useState("default");
  return (
    <div>
      <div data-slot="chat-composer">
        <textarea aria-label="Message" defaultValue={draft} />
        <PlanModeControl supported={supported} on={mode === "review"} onToggle={() => setMode(nextPlanInteractionMode(mode))}
          canApprove={canApprove} draftEmpty={!draft} onApprove={onApprove} />
      </div>
      <input aria-label="Elsewhere" />
      <output aria-label="mode">{mode}</output>
    </div>
  );
}

// Fault: ⇧Tab is hijacked outside the composer, or Plan mode cannot be turned on from the keyboard.
it("toggles with ⇧Tab only while focus is in its composer, and shows the Plan mode pill", () => {
  render(<Composer />);
  fireEvent.keyDown(screen.getByLabelText("Elsewhere"), { key: "Tab", shiftKey: true });
  expect(screen.getByLabelText("mode").textContent).toBe("default");
  fireEvent.keyDown(screen.getByLabelText("Message"), { key: "Tab", shiftKey: true });
  expect(screen.getByLabelText("mode").textContent).toBe("review");
  const pill = screen.getByRole("button", { pressed: true });
  expect(pill.textContent).toBe("Plan mode");
  expect(pill.getAttribute("aria-label")).toBe(`Plan mode · ${PLAN_MODE_SENTENCE}`);
  fireEvent.click(pill);
  expect(screen.getByLabelText("mode").textContent).toBe("default");
});

// Fault: ⌘↩ approves while the user is writing their own message, or approves with nothing to approve.
it("approves a waiting plan with the button or ⌘↩, but never over a draft", () => {
  const onApprove = vi.fn();
  render(<Composer canApprove onApprove={onApprove} />);
  // A waiting plan is approvable whatever the toggle says (it comes from the completed Plan run).
  fireEvent.keyDown(screen.getByLabelText("Message"), { key: "Enter", metaKey: true });
  expect(onApprove).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: /^Plan mode/ }));
  expect(onApprove).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText(/Approve plan/));
  expect(onApprove).toHaveBeenCalledTimes(2);
  cleanup();
  const drafted = vi.fn();
  render(<Composer canApprove draft="Actually, wait" onApprove={drafted} />);
  fireEvent.click(screen.getByRole("button", { name: /^Plan mode/ }));
  fireEvent.keyDown(screen.getByLabelText("Message"), { key: "Enter", ctrlKey: true });
  expect(drafted).not.toHaveBeenCalled();
});

it("is hidden, and ⇧Tab does nothing, when the agent cannot plan first", () => {
  render(<Composer supported={false} />);
  expect(screen.queryByRole("button", { name: /Plan/ })).toBeNull();
  fireEvent.keyDown(screen.getByLabelText("Message"), { key: "Tab", shiftKey: true });
  expect(screen.getByLabelText("mode").textContent).toBe("default");
  expect(planModeSupported(["default"])).toBe(false);
  expect(planModeSupported(["default", "review"])).toBe(true);
  // Fault (Codex P0-5): a Codex session keeps its launch sandbox, so Plan could edit files or Act could not; hidden.
  expect(planModeSupported(["default", "review"], "codex")).toBe(false);
  expect(planModeSupported(["default", "review"], "claude_code")).toBe(true);
});

// Fault: clicking Approve plan with a written follow-up sends only the approval and discards the draft.
it("disables Approve plan while the composer has a draft", () => {
  const onApprove = vi.fn();
  render(<PlanModeControl supported on onToggle={() => {}} canApprove onApprove={onApprove} draftEmpty={false} />);
  const button = screen.getByRole("button", { name: /Approve plan/ }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(onApprove).not.toHaveBeenCalled();
});

// Fault (Codex P1-5): approval was inferred from the toggle and the last message, so switching to Plan after an
// ordinary reply offered approval for a plan that never ran, and switching away hid a real plan's approval.
it("offers approval only for the reply of a completed Plan run, whatever the toggle says", () => {
  const msg = (role: string, runId?: string) => ({ role, ...(runId ? { runId } : {}) });
  const run = (id: string, interactionMode: string, status = "completed") => ({ id, interactionMode, status });
  expect(planAwaitingApproval({ messages: [msg("user"), msg("assistant", "run_plan")], runs: [run("run_plan", "review")] })).toBe(true);
  expect(planAwaitingApproval({ messages: [msg("user"), msg("assistant", "run_act")], runs: [run("run_act", "default")] })).toBe(false);
  expect(planAwaitingApproval({ messages: [msg("assistant", "run_plan"), msg("user")], runs: [run("run_plan", "review")] })).toBe(false);
  expect(planAwaitingApproval({ messages: [msg("assistant", "run_plan")], runs: [run("run_plan", "review", "failed")] })).toBe(false);
  expect(planAwaitingApproval(null)).toBe(false);
  const onApprove = vi.fn();
  render(<PlanModeControl supported on={false} onToggle={() => {}} canApprove onApprove={onApprove} />);
  fireEvent.click(screen.getByRole("button", { name: /Approve plan/ }));
  expect(onApprove).toHaveBeenCalledOnce();
});
