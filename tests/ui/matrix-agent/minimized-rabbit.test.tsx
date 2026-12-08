// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MinimizedRabbit } from "../../../packages/ui/src/matrix-agent/MinimizedRabbit";
import { createMatrixAgentStore, MatrixAgentStoreProvider, type MatrixAgentStore } from "../../../packages/ui/src/matrix-agent/matrix-agent-store";
import { rabbitPlacementKey, type RabbitPlacementStorage } from "../../../packages/ui/src/matrix-agent/placement-store";
import { PEEK_VISIBLE_MS } from "../../../packages/ui/src/matrix-agent/peek";
import type { AgentInboxModel } from "../../../packages/ui/src/agent-inbox-model";

const NOW = Date.parse("2026-12-08T08:00:00Z");

function memoryStorage(): RabbitPlacementStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, read: (key) => data.get(key) ?? null, write: (key, value) => { data.set(key, value); } };
}

function needsInbox(key = "n1", title = "fix-ci", message = "approve the test run?"): AgentInboxModel {
  return {
    items: [{ key, group: "needs", pill: "Approval", avatar: "claude", title, subline: ["Claude"], message, at: new Date(NOW).toISOString(), target: { kind: "thread", threadId: "t1" } }],
    counts: { all: 1, needs: 1, running: 0, done: 0 }, truncated: false,
  };
}

function pointer(type: "pointerDown" | "pointerMove" | "pointerUp", target: Element, x: number, y: number) {
  fireEvent[type](target, { pointerId: 1, button: 0, clientX: x, clientY: y });
}

let store: MatrixAgentStore;
beforeEach(() => {
  store = createMatrixAgentStore({ now: () => NOW });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

function mount(storage = memoryStorage(), view: "desktop" | "canvas" | "studio" = "desktop", onOpenTarget = vi.fn(), wrapper?: { onPointerDown?: () => void; onWheel?: () => void }) {
  const utils = render(<MatrixAgentStoreProvider store={store}>
    <div data-testid="canvas-surface" onPointerDown={wrapper?.onPointerDown} onWheel={wrapper?.onWheel}>
      <MinimizedRabbit view={view} zIndex={665} storage={storage} onOpenTarget={onOpenTarget} />
    </div>
  </MatrixAgentStoreProvider>);
  return { ...utils, storage, onOpenTarget };
}

describe("MinimizedRabbit", () => {
  it("sits bottom-right by default and opens the overlay on click", () => {
    mount();
    const bubble = screen.getByTestId("minimized-rabbit");
    expect(bubble).toHaveStyle({ left: `${1440 - 48 - 24}px`, top: `${900 - 48 - 112}px`, zIndex: "665" });
    pointer("pointerDown", bubble, 1390, 850);
    pointer("pointerUp", bubble, 1391, 850);
    expect(store.getSnapshot().open).toBe(true);
    expect(screen.queryByTestId("minimized-rabbit")).toBeNull();
  });

  it("opens from an assistive-technology click but not from the click after a drag", () => {
    mount();
    const bubble = screen.getByTestId("minimized-rabbit");
    pointer("pointerDown", bubble, 1390, 850);
    pointer("pointerMove", bubble, 1300, 700);
    pointer("pointerUp", bubble, 1300, 700);
    fireEvent.click(bubble, { detail: 1 });
    expect(store.getSnapshot().open).toBe(false);
    fireEvent.click(bubble);
    expect(store.getSnapshot().open).toBe(true);
  });

  it("lights the snap zone mid-drag, snaps on release and remembers the spot per view", () => {
    const storage = memoryStorage();
    const first = mount(storage, "desktop");
    const bubble = screen.getByTestId("minimized-rabbit");
    pointer("pointerDown", bubble, 1390, 850);
    pointer("pointerMove", bubble, 800, 400);
    expect(screen.queryByTestId("rabbit-snap-zone")).toBeNull();
    pointer("pointerMove", bubble, 1420, 400);
    expect(screen.getByTestId("rabbit-snap-zone")).toHaveAttribute("data-edge", "right");
    expect(screen.getByText("Release to snap right")).toBeInTheDocument();
    pointer("pointerUp", bubble, 1420, 400);
    expect(store.getSnapshot().open).toBe(false);
    expect(screen.getByTestId("minimized-rabbit")).toHaveAttribute("data-tucked", "right");
    expect(JSON.parse(storage.data.get(rabbitPlacementKey("desktop"))!)).toMatchObject({ kind: "tucked", edge: "right" });
    expect(storage.data.has(rabbitPlacementKey("canvas"))).toBe(false);
    first.unmount();
    // A reload reads the same spot; another view keeps its own default.
    mount(storage, "desktop");
    expect(screen.getByTestId("minimized-rabbit")).toHaveAttribute("data-tucked", "right");
    cleanup();
    mount(storage, "canvas");
    expect(screen.getByTestId("minimized-rabbit")).not.toHaveAttribute("data-tucked");
  });

  it("moves with arrow keys and 32 px with Shift", () => {
    mount();
    const bubble = screen.getByTestId("minimized-rabbit");
    fireEvent.keyDown(bubble, { key: "ArrowLeft" });
    expect(bubble).toHaveStyle({ left: `${1440 - 48 - 24 - 8}px` });
    fireEvent.keyDown(bubble, { key: "ArrowUp", shiftKey: true });
    expect(bubble).toHaveStyle({ top: `${900 - 48 - 112 - 32}px` });
  });

  it("keeps rabbit pointer and wheel events away from canvas pan handlers", () => {
    const onPointerDown = vi.fn();
    const onWheel = vi.fn();
    mount(memoryStorage(), "canvas", vi.fn(), { onPointerDown, onWheel });
    const bubble = screen.getByTestId("minimized-rabbit");
    pointer("pointerDown", bubble, 1390, 850);
    fireEvent.wheel(bubble, { deltaY: 40 });
    expect(onPointerDown).not.toHaveBeenCalled();
    expect(onWheel).not.toHaveBeenCalled();
  });

  it("badges the count, peeks the item with Open and hides the peek after 6 s", () => {
    vi.useFakeTimers();
    const { onOpenTarget } = mount();
    act(() => store.setInbox(needsInbox()));
    expect(screen.getByTestId("rabbit-badge")).toHaveTextContent("1");
    expect(screen.getByTestId("rabbit-peek")).toHaveTextContent("fix-ci needs you · approve the test run?");
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(onOpenTarget).toHaveBeenCalledWith({ kind: "thread", threadId: "t1" });
    expect(screen.queryByTestId("rabbit-peek")).toBeNull();
    act(() => store.setInbox(needsInbox("n2", "ux-pass", "pick a design")));
    expect(screen.getByTestId("rabbit-peek")).toHaveTextContent("ux-pass needs you");
    act(() => { vi.advanceTimersByTime(PEEK_VISIBLE_MS + 10); });
    expect(screen.queryByTestId("rabbit-peek")).toBeNull();
  });

  it("moves the peek out of the way when a composer appears while it shows", () => {
    vi.useFakeTimers();
    mount();
    act(() => store.setInbox(needsInbox()));
    expect(screen.getByTestId("rabbit-peek")).toBeInTheDocument();
    const composer = document.createElement("div");
    composer.setAttribute("data-matrix-composer", "");
    composer.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, x: 0, y: 0, toJSON: () => ({}) });
    document.body.appendChild(composer);
    try {
      act(() => { vi.advanceTimersByTime(600); });
      expect(screen.queryByTestId("rabbit-peek")).toBeNull();
    } finally { composer.remove(); }
  });

  it("never places the peek over a composer", () => {
    const composer = document.createElement("div");
    composer.setAttribute("data-matrix-composer", "");
    composer.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, x: 0, y: 0, toJSON: () => ({}) });
    document.body.appendChild(composer);
    try {
      mount();
      act(() => store.setInbox(needsInbox()));
      expect(screen.queryByTestId("rabbit-peek")).toBeNull();
      expect(screen.getByTestId("rabbit-badge")).toHaveTextContent("1");
    } finally { composer.remove(); }
  });

  it("shows the status card on hover", () => {
    vi.useFakeTimers();
    mount();
    act(() => store.setInbox({ items: [{ key: "r", group: "running", pill: "Running", avatar: "codex", title: "Drafting launch notes", subline: [], at: new Date(NOW).toISOString() }], counts: { all: 1, needs: 0, running: 1, done: 0 }, truncated: false }));
    fireEvent.pointerEnter(screen.getByTestId("minimized-rabbit"));
    act(() => { vi.advanceTimersByTime(400); });
    const card = screen.getByTestId("rabbit-hover-card");
    expect(card).toHaveTextContent("the rabbit · working");
    expect(card).toHaveTextContent("Click to open Chat · drag to move");
    // Task titles never enter session replay (the card is portaled, so no parent can block it).
    expect(card).toHaveClass("ph-no-capture");
  });

  it("does not bring a peek back after a hover card replaced it", () => {
    vi.useFakeTimers();
    mount();
    act(() => store.setInbox(needsInbox()));
    expect(screen.getByTestId("rabbit-peek")).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(PEEK_VISIBLE_MS + 10); });
    expect(screen.queryByTestId("rabbit-peek")).toBeNull();
    fireEvent.pointerEnter(screen.getByTestId("minimized-rabbit"));
    act(() => { vi.advanceTimersByTime(400); });
    fireEvent.pointerLeave(screen.getByTestId("minimized-rabbit"));
    act(() => { vi.advanceTimersByTime(10); });
    expect(screen.queryByTestId("rabbit-peek")).toBeNull();
  });

  it("keeps the peek off the real Chat composers (data-slot markers)", () => {
    for (const slot of ["chat-composer", "shared-chat-composer"]) {
      const composer = document.createElement("div");
      composer.setAttribute("data-slot", slot);
      composer.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, x: 0, y: 0, toJSON: () => ({}) });
      document.body.appendChild(composer);
      try {
        store = createMatrixAgentStore({ now: () => NOW });
        const view = mount();
        act(() => store.setInbox(needsInbox(`k-${slot}`)));
        expect(screen.queryByTestId("rabbit-peek")).toBeNull();
        view.unmount();
      } finally { composer.remove(); }
    }
  });
});
