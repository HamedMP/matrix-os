// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MissionControlApp, createMissionFixtureClient, useLiveRefresh } from "../../../packages/ui/src/mission-control/index.js";

const NOW = new Date("2026-12-09T10:00:00.000Z");
const now = () => NOW;
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
  Element.prototype.scrollIntoView ??= vi.fn();
  Element.prototype.hasPointerCapture ??= vi.fn(() => false);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new Event("visibilitychange"));
}

function Poller({ refresh, failing = false }: { refresh: () => void; failing?: boolean }) {
  useLiveRefresh(refresh, { intervalMs: 1_000, maxMs: 8_000, failing });
  return null;
}

describe("useLiveRefresh (P1: screens refresh while visible)", () => {
  it("refreshes on an interval, backs off while failing, pauses when hidden and stops on unmount", () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const view = render(<Poller refresh={refresh} />);
    act(() => { vi.advanceTimersByTime(3_000); });
    expect(refresh).toHaveBeenCalledTimes(3);
    view.rerender(<Poller refresh={refresh} failing />);
    refresh.mockClear();
    act(() => { vi.advanceTimersByTime(3_000); });
    // Fault: a failing source hammered at the base interval.
    expect(refresh.mock.calls.length).toBeLessThanOrEqual(2);
    view.rerender(<Poller refresh={refresh} />);
    act(() => { setVisibility("hidden"); });
    refresh.mockClear();
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(refresh).not.toHaveBeenCalled();
    act(() => { setVisibility("visible"); });
    expect(refresh).toHaveBeenCalledTimes(1);
    view.unmount();
    refresh.mockClear();
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("re-review N-1, N-2: the poll waits for loads and backs off", () => {
  // Fault: a tick aborts a load slower than the interval, so the Board stays on Loading forever.
  it("lets a load slower than the interval finish", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fixture = createMissionFixtureClient({ now });
    const data = await fixture.goals.list();
    vi.spyOn(fixture.goals, "list").mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(data), 8_000)));
    render(<MissionControlApp client={fixture} now={NOW} />);
    // One second at a time, so each poll tick runs its reload effect while the slow load is still in flight.
    for (let i = 0; i < 20; i += 1) await act(async () => { vi.advanceTimersByTime(1_000); });
    expect((await screen.findAllByTestId("board-row")).length).toBeGreaterThan(0);
  });

  // Fault: a failing source polled every 10 s forever instead of backing off toward the cap.
  it("doubles the interval while every refresh fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fixture = createMissionFixtureClient({ now, scenario: "error" });
    const list = vi.spyOn(fixture.goals, "list");
    render(<MissionControlApp client={fixture} now={NOW} />);
    for (let i = 0; i < 12; i += 1) await act(async () => { vi.advanceTimersByTime(5_000); });
    // 0 s, then 5, 10, 20 and 40 s apart at most: 4 calls in 60 s, not 7.
    expect(list.mock.calls.length).toBeLessThanOrEqual(4);
  });
});

describe("Running refreshes and shows its states (P1, P2-4)", () => {
  it("moves a card from progress to failed without a reload from the owner", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fixture = createMissionFixtureClient({ now });
    const [moving] = await fixture.moves.list();
    const list = vi.spyOn(fixture.moves, "list");
    render(<MissionControlApp client={fixture} now={NOW} initialTab="running" />);
    expect(await screen.findByRole("article", { name: "ws9-d2-runs moving" })).toBeTruthy();
    list.mockResolvedValue([{ ...moving!, state: "failed", error: "Codex didn't start. Nothing moved.", revision: 3 }]);
    await act(async () => { vi.advanceTimersByTime(6_000); });
    expect(await screen.findByRole("article", { name: "ws9-d2-runs move failed" })).toBeTruthy();
  });

  it("shows an error with Retry instead of a blank tab", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ scenario: "error" })} now={NOW} initialTab="running" />);
    expect(await screen.findByText("Running unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("drawers and dialogs never show another item's data (P2-1, P2-2)", () => {
  async function openGoal(name: RegExp) {
    const rows = await screen.findAllByTestId("board-row");
    const row = rows.find((entry) => within(entry).queryByRole("button", { name }))!;
    fireEvent.click(within(row).getByRole("button", { name }));
  }

  it("drops goal A's detail while goal B loads", async () => {
    const fixture = createMissionFixtureClient({ now });
    render(<MissionControlApp client={fixture} now={NOW} />);
    await openGoal(/WS-9/);
    expect(await screen.findByText("Stalled 42m · ws9-d2-runs")).toBeTruthy();
    vi.spyOn(fixture.goals, "get").mockReturnValue(new Promise(() => undefined));
    await openGoal(/WS-11/);
    expect(screen.queryByText("Stalled 42m · ws9-d2-runs")).toBeNull();
    expect(screen.queryByRole("button", { name: "Nudge" })).toBeNull();
  });

  it("opens Move for a second agent without the first agent's targets, and only moves once targets loaded", async () => {
    const fixture = createMissionFixtureClient({ now, story: "saturated" });
    render(<MissionControlApp client={fixture} now={NOW} />);
    await openGoal(/WS-9/);
    fireEvent.click(await screen.findByRole("button", { name: "Move to Codex…" }));
    expect(await screen.findByRole("radio", { name: /Codex · Pro/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    vi.spyOn(fixture.moves, "options").mockReturnValue(new Promise(() => undefined));
    fireEvent.click(screen.getByRole("button", { name: "Move 3 agents…" }));
    const dialog = await screen.findByRole("dialog", { name: "Move 3 agents" });
    expect(within(dialog).queryByRole("radio")).toBeNull();
    expect((within(dialog).getByRole("button", { name: "Move" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("drawers overlay the board with Escape, light dismiss and focus return (P2-3)", () => {
  it("opens over the board, closes on Escape and returns focus to the row", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} now={NOW} />);
    const rows = await screen.findAllByTestId("board-row");
    const trigger = within(rows[0]!).getByRole("button", { name: /WS-11/ });
    trigger.focus();
    fireEvent.click(trigger);
    const sheet = await screen.findByRole("dialog", { name: "WS-11 Team & org" });
    expect(sheet.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(sheet, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "WS-11 Team & org" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on an outside click and when the same row is clicked again", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} now={NOW} />);
    const rows = await screen.findAllByTestId("board-row");
    const trigger = within(rows[0]!).getByRole("button", { name: /WS-11/ });
    fireEvent.click(trigger);
    expect(await screen.findByRole("dialog", { name: "WS-11 Team & org" })).toBeTruthy();
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    expect(screen.queryByRole("dialog", { name: "WS-11 Team & org" })).toBeNull();
    fireEvent.click(trigger);
    expect(await screen.findByRole("dialog", { name: "WS-11 Team & org" })).toBeTruthy();
    fireEvent.pointerDown(screen.getByText("space · 17 goals · 41 agents on 3 computers"));
    expect(screen.queryByRole("dialog", { name: "WS-11 Team & org" })).toBeNull();
  });

  // Fault (live 85.5): focusing the first control on open landed on the header's info button, so its tooltip
  // opened over the drawer by itself. The sheet takes focus itself; Tab then reaches the first control.
  it("takes focus on the sheet, not on an info button, when the Fleet opens", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} now={NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open fleet" }));
    const sheet = await screen.findByRole("dialog", { name: "Fleet" });
    expect(document.activeElement).toBe(sheet);
    await within(sheet).findByText("Accounts");
    const focusables = sheet.querySelectorAll<HTMLElement>("button:not([disabled])");
    fireEvent.keyDown(sheet, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(focusables[focusables.length - 1]);
  });

  it("keeps Tab inside the open drawer", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} now={NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open fleet" }));
    const sheet = await screen.findByRole("dialog", { name: "Fleet" });
    await within(sheet).findByText("Accounts");
    const focusables = sheet.querySelectorAll<HTMLElement>("button:not([disabled])");
    focusables[focusables.length - 1]!.focus();
    fireEvent.keyDown(sheet, { key: "Tab" });
    expect(document.activeElement).toBe(focusables[0]);
  });
});

describe("private agent content stays out of session replay (P2-5)", () => {
  it("marks permission cards, Needs-you rows and the drawer's agent lines ph-no-capture", async () => {
    render(<MissionControlApp client={createMissionFixtureClient({ now })} now={NOW} initialTab="activity" />);
    const card = await screen.findByRole("article", { name: /ux-pass wants to run/ });
    expect(card.closest(".ph-no-capture")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Needs you" }).closest(".ph-no-capture")).toBeTruthy();
    cleanup();
    render(<MissionControlApp client={createMissionFixtureClient({ now })} now={NOW} />);
    const rows = await screen.findAllByTestId("board-row");
    const row = rows.find((entry) => within(entry).queryByRole("button", { name: /WS-9/ }))!;
    fireEvent.click(within(row).getByRole("button", { name: /WS-9/ }));
    expect((await screen.findByText("… no output for 42m")).closest(".ph-no-capture")).toBeTruthy();
  });
});
