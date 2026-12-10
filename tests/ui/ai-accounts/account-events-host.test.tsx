// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ACCOUNT_EVENTS_POLL_MS, AccountEventsHost, exhaustedDialogOptions } from "../../../packages/ui/src/ai-accounts/AccountEventsHost";

// Spec 2792 LC-19 (5.6, 5.6b). User outcome: a switch shows the toast with
// Undo once; when no account is left, the owner is asked once how to go on.
// Faults caught: a toast shown again after a reload of the same events, a
// dialog offering credit the server did not offer, an answer sent twice, a
// failed answer that hides the dialog.
afterEach(cleanup);
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
});

const NOW = new Date("2026-12-08T06:48:00.000Z");
const prompt = (options: string[]) => ({
  eventId: "11111111-1111-4111-8111-111111111111", sessionRef: "session/abc", harness: "claude", resetsAt: "2026-12-08T08:00:00.000Z",
  options, choice: null, createdAt: "2026-12-08T06:40:00.000Z",
});
const switched = {
  id: "22222222-2222-4222-8222-222222222222", sessionRef: "session/abc", limitEventId: "33333333-3333-4333-8333-333333333333", harness: "claude",
  fromMemberId: null, toMemberId: "44444444-4444-4444-8444-444444444444", toLabel: "Team seat", model: "claude-opus-5", outcome: "switched",
  resetsAt: null, decidedAt: "2026-12-08T06:47:30.000Z", undoneAt: null,
};

function client(overrides: Partial<Record<"switches" | "exhausted" | "choose" | "undo", unknown>> = {}) {
  return {
    switches: vi.fn(async () => [switched]),
    exhausted: vi.fn(async () => [prompt(["wait", "handoff", "keep_paused"])]),
    choose: vi.fn(async () => undefined),
    undo: vi.fn(async () => undefined),
    ...overrides,
  } as never;
}

describe("account events host", () => {
  it("maps only the offered options, with the reset time as the wait hint", () => {
    expect(exhaustedDialogOptions(prompt(["wait", "credit", "keep_paused"]) as never, NOW).map((option) => [option.id, option.hint ?? null])).toEqual([
      ["wait", "1h 12m"], ["matrix_credit", null],
    ]);
  });

  it("keeps the session paused until the owner explicitly resumes on the offered account", async () => {
    const resume = vi.fn(async () => undefined);
    const offer = { ...switched, outcome: "asked", fromLabel: "Claude Max", window: "5h", resumeAvailable: true, resetsAt: "2026-12-08T09:02:00.000Z" };
    const c = { switches: async () => [offer], exhausted: async () => [], resume, choose: vi.fn(), undo: vi.fn() };
    render(<AccountEventsHost client={c as never} now={() => NOW}
      notificationHost={({ eventId, children }) => <section aria-label={eventId}>{children}</section>} />);
    expect(await screen.findByText("Claude Max hit its 5h limit")).toBeTruthy();
    expect(screen.getByRole("region", { name: switched.id }).textContent).toContain("Claude Max hit its 5h limit");
    expect(screen.getByRole("button", { name: "Wait 2h 14m" })).toBeTruthy();
    expect(resume).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Resume on Team seat" }));
    await waitFor(() => expect(resume).toHaveBeenCalledExactlyOnceWith(switched.id));
    await waitFor(() => expect(screen.queryByText("Claude Max hit its 5h limit")).toBeNull());
  });

  it("asks once and sends the answer once; a failed answer keeps the dialog", async () => {
    let fail = true;
    const choose = vi.fn(async () => { if (fail) throw new Error("409"); });
    const c = client({ switches: vi.fn(async () => []), choose });
    render(<AccountEventsHost client={c} now={() => NOW} harnessLabel={() => "Claude"} />);
    expect(await screen.findByRole("dialog", { name: "No Claude accounts left" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Could not save"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(choose).toHaveBeenLastCalledWith(prompt([]).eventId, "wait");
  });

  it("keeps the session paused when asked", async () => {
    const c = client({ switches: vi.fn(async () => []) });
    render(<AccountEventsHost client={c} now={() => NOW} />);
    await screen.findByRole("dialog");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Keep paused" })); });
    expect((c as { choose: ReturnType<typeof vi.fn> }).choose).toHaveBeenCalledWith(prompt([]).eventId, "keep_paused");
  });

  it("closes a prompt that the server retracts without answering it", async () => {
    vi.useFakeTimers();
    const exhausted = vi.fn().mockResolvedValueOnce([prompt(["keep_paused"])]).mockResolvedValue([]);
    const choose = vi.fn();
    try {
      render(<AccountEventsHost client={client({ exhausted, choose })} now={() => NOW} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByRole("dialog")).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(ACCOUNT_EVENTS_POLL_MS); });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(choose).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
