// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { AgentSheet } from "../../../packages/ui/src/matrix-agent/AgentSheet";
import { MobileRabbitFab, HOLD_TO_TALK_MS } from "../../../packages/ui/src/matrix-agent/MobileRabbitFab";
import { createMatrixAgentStore, MatrixAgentStoreProvider } from "../../../packages/ui/src/matrix-agent/matrix-agent-store";

const showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = showModal;
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  showModal.mockClear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
const NOW = Date.parse("2026-12-08T08:00:00Z");

function mount(store = createMatrixAgentStore({ now: () => NOW }), hold = { start: vi.fn(), end: vi.fn() }) {
  const port = { submit: vi.fn(async () => true), openChatTab: vi.fn(() => true) };
  render(<MatrixAgentStoreProvider store={store}>
    <MobileRabbitFab zIndex={665} onHoldStart={hold.start} onHoldEnd={hold.end} />
    <AgentSheet port={port} zIndex={665} />
  </MatrixAgentStoreProvider>);
  return { store, port, hold };
}

describe("Web Mobile rabbit and agent sheet", () => {
  it("opens the sheet in the shared modal Dialog, so focus cannot reach the page behind it", () => {
    const { store } = mount();
    act(() => store.open());
    const sheet = screen.getByTestId("agent-sheet");
    expect(sheet.closest("dialog")).toHaveClass("matrix-dialog-overlay");
    expect(sheet).toHaveClass("ph-no-capture");
    expect(showModal).toHaveBeenCalledOnce();
  });

  it("keeps a hold tied to the finger that started it when a second finger lands", () => {
    vi.useFakeTimers();
    const { store, hold } = mount();
    const rabbit = screen.getByTestId("mobile-rabbit");
    fireEvent.pointerDown(rabbit, { pointerId: 1 });
    act(() => { vi.advanceTimersByTime(HOLD_TO_TALK_MS + 10); });
    expect(hold.start).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(rabbit, { pointerId: 2 });
    fireEvent.pointerUp(rabbit, { pointerId: 2 });
    expect(hold.end).not.toHaveBeenCalled();
    expect(store.getSnapshot().open).toBe(false);
    fireEvent.pointerUp(rabbit, { pointerId: 1 });
    expect(hold.end).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().open).toBe(false);
  });

  it("ends a hold when the pointer is lost outside the rabbit", () => {
    vi.useFakeTimers();
    const { hold } = mount();
    const rabbit = screen.getByTestId("mobile-rabbit");
    fireEvent.pointerDown(rabbit, { pointerId: 3 });
    act(() => { vi.advanceTimersByTime(HOLD_TO_TALK_MS + 10); });
    expect(hold.start).toHaveBeenCalledTimes(1);
    fireEvent.lostPointerCapture(rabbit, { pointerId: 3 });
    expect(hold.end).toHaveBeenCalledTimes(1);
  });

  it("opens from an assistive-technology click, and a pointer tap opens it once", () => {
    const { store } = mount();
    fireEvent.click(screen.getByTestId("mobile-rabbit"));
    expect(store.getSnapshot().open).toBe(true);
    act(() => store.close());
    const before = store.getSnapshot().openGeneration;
    fireEvent.pointerDown(screen.getByTestId("mobile-rabbit"));
    fireEvent.pointerUp(screen.getByTestId("mobile-rabbit"));
    expect(store.getSnapshot().openGeneration).toBe(before + 1);
  });

  it("taps the rabbit open into a half-height sheet that closes on Escape", () => {
    const { store } = mount();
    fireEvent.pointerDown(screen.getByTestId("mobile-rabbit"));
    fireEvent.pointerUp(screen.getByTestId("mobile-rabbit"));
    expect(store.getSnapshot().open).toBe(true);
    expect(screen.getByTestId("agent-sheet")).toBeInTheDocument();
    expect(screen.queryByTestId("mobile-rabbit")).toBeNull();
    fireEvent(screen.getByRole("dialog", { name: "Matrix" }), new Event("cancel", { cancelable: true }));
    expect(store.getSnapshot().open).toBe(false);
  });

  it("press and hold talks instead of opening the sheet", () => {
    vi.useFakeTimers();
    const { store, hold } = mount();
    fireEvent.pointerDown(screen.getByTestId("mobile-rabbit"));
    act(() => { vi.advanceTimersByTime(HOLD_TO_TALK_MS + 10); });
    expect(hold.start).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(screen.getByTestId("mobile-rabbit"));
    expect(hold.end).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().open).toBe(false);
  });

  it("never starts talk after the rabbit goes away mid-press", () => {
    vi.useFakeTimers();
    const store = createMatrixAgentStore({ now: () => NOW });
    const hold = { start: vi.fn(), end: vi.fn() };
    const view = render(<MatrixAgentStoreProvider store={store}><MobileRabbitFab zIndex={665} onHoldStart={hold.start} onHoldEnd={hold.end} /></MatrixAgentStoreProvider>);
    fireEvent.pointerDown(screen.getByTestId("mobile-rabbit"));
    view.unmount();
    act(() => { vi.advanceTimersByTime(HOLD_TO_TALK_MS + 50); });
    expect(hold.start).not.toHaveBeenCalled();
  });

  it("badges the needs-you count like the desktop rabbit", () => {
    const { store } = mount();
    act(() => store.setInbox({ items: [{ key: "n", group: "needs", pill: "Approval", avatar: "claude", title: "fix-ci", subline: [], at: new Date(NOW).toISOString() }], counts: { all: 1, needs: 1, running: 0, done: 0 }, truncated: false }));
    expect(screen.getByTestId("rabbit-badge")).toHaveTextContent("1");
  });

  it("keeps the sheet clear of the home indicator and notch (safe-area insets) at half height", async () => {
    const css = await readFile(resolve(process.cwd(), "packages/ui/src/matrix-agent/matrix-agent.css"), "utf8");
    const sheet = css.slice(css.indexOf(".matrix-agent-sheet {"), css.indexOf("}", css.indexOf(".matrix-agent-sheet {")));
    expect(sheet).toContain("height: 50dvh");
    expect(sheet).toContain("env(safe-area-inset-bottom");
    expect(css).toMatch(/\.matrix-agent-fab \{[^}]*safe-area-inset-bottom/);
  });
});

describe("Web Mobile rabbit above a tab bar", () => {
  it("clears the tab bar plus the safe area when a clearance is given", () => {
    render(<MatrixAgentStoreProvider store={createMatrixAgentStore()}><MobileRabbitFab zIndex={665} bottomClearancePx={49} /></MatrixAgentStoreProvider>);
    const style = screen.getByTestId("mobile-rabbit").getAttribute("style") ?? "";
    expect(style).toMatch(/bottom: calc\(.*65px/);
    expect(style).toContain("safe-area-inset-bottom");
  });
});
