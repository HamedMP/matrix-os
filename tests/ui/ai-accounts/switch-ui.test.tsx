// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NoAccountsDialog } from "../../../packages/ui/src/ai-accounts/NoAccountsDialog.js";
import { SwitchToast } from "../../../packages/ui/src/ai-accounts/SwitchToast.js";

afterEach(cleanup);
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
});

// Spec 2792 LC-19, Figma 5.6 (3063:19903) and 5.6b (3079:27581). User
// outcomes: an automatic switch shows a quiet toast with Undo; when every
// account is out, the owner picks one of the ways forward. Faults caught: a
// toast for a decision that was not a switch, an option offered that the
// host did not provide.
const event = {
  id: "00000000-0000-4000-8000-000000000001", sessionRef: "s", limitEventId: "00000000-0000-4000-8000-000000000002",
  harness: "claude" as const, fromMemberId: null, toMemberId: "00000000-0000-4000-8000-000000000003", toLabel: "Team seat",
  model: "claude-opus-5", outcome: "switched" as const, resetsAt: null, decidedAt: "2026-12-08T03:00:00.000Z", undoneAt: null,
};

describe("SwitchToast", () => {
  it("names the new account with Undo, and shows nothing for other outcomes", () => {
    const onUndo = vi.fn();
    const { rerender, container } = render(<SwitchToast event={event} onUndo={onUndo} onDismiss={() => undefined} />);
    expect(screen.getByRole("status").textContent).toContain("Switched to Team seat");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    rerender(<SwitchToast event={{ ...event, outcome: "exhausted", toLabel: null }} onUndo={onUndo} onDismiss={() => undefined} />);
    expect(container.textContent).toBe("");
  });
});

describe("NoAccountsDialog", () => {
  it("requires a fresh choice if the selected account option disappears", () => {
    const onContinue = vi.fn();
    const props = { harnessLabel: "Claude", sessionLabel: "This session", onKeepPaused: vi.fn(), onContinue };
    const credit = { id: "matrix_credit" as const, title: "Use credit", detail: "Continue now" };
    const wait = { id: "wait" as const, title: "Wait", detail: "Continue after reset" };
    const { rerender } = render(<NoAccountsDialog {...props} options={[credit, wait]} />);
    rerender(<NoAccountsDialog {...props} options={[wait]} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onContinue).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: /Wait/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onContinue).toHaveBeenCalledWith("wait");
  });
  it("keeps the session paused on dismissal and waits for an in-flight answer", () => {
    const onKeepPaused = vi.fn();
    const props = { harnessLabel: "Claude", sessionLabel: "This session", options: [], onContinue: vi.fn(), onKeepPaused };
    const { rerender } = render(<NoAccountsDialog {...props} busy />);
    const dialog = screen.getByRole("dialog");
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(onKeepPaused).not.toHaveBeenCalled();
    rerender(<NoAccountsDialog {...props} />);
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(onKeepPaused).toHaveBeenCalledTimes(1);
    expect(props.onContinue).not.toHaveBeenCalled();
  });
  it("offers only the given ways forward and continues with the chosen one", () => {
    const onContinue = vi.fn();
    render(
      <NoAccountsDialog harnessLabel="Claude" sessionLabel="release-notes" onKeepPaused={() => undefined} onContinue={onContinue}
        options={[{ id: "handoff", title: "Switch to Codex", detail: "Hands off with a summary" }, { id: "wait", title: "Wait for the reset", detail: "Continues automatically", hint: "1h 12m" }]} />,
    );
    expect(screen.getByRole("dialog", { name: "No Claude accounts left" }).tagName).toBe("DIALOG");
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(screen.queryByText(/Matrix AI credit/)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Wait for the reset/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onContinue).toHaveBeenCalledWith("wait");
  });
});
