// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrainGraph } from "@matrix-os/contracts/brain";
import { GraphView } from "../../../packages/ui/src/brain/graph/GraphView.js";
import * as graphLayout from "../../../packages/ui/src/brain/graph/use-graph-layout.js";

const graph = (overrides: Partial<BrainGraph> = {}): BrainGraph => ({
  nodes: [
    { id: "1", path: "Projects/Trip.md", title: "Trip", type: "project", linkCount: 2, updatedAt: "2026-12-07T10:00:00.000Z" },
    { id: "2", path: "People/Maya.md", title: "Maya", type: "person", linkCount: 1, updatedAt: "2026-12-07T10:00:00.000Z" },
  ],
  edges: [{ source: "1", target: "2" }],
  hiddenCount: 0,
  typeCounts: { note: 5, person: 1, project: 1, daily: 0 },
  focus: null,
  ...overrides,
});

describe("GraphView", () => {
  afterEach(cleanup);
  void React;

  it("shows true counts, the hidden count and per-type filter counts", async () => {
    const loadGraph = vi.fn().mockResolvedValue(graph({ hiddenCount: 12 }));
    render(<GraphView loadGraph={loadGraph} currentPath={null} onOpenNote={vi.fn()} />);
    expect(await screen.findByText(/2 notes · 1 link · 12 more hidden/)).toBeTruthy();
    expect(screen.getByText("Notes").parentElement?.textContent).toContain("5");
    expect((screen.getByRole("button", { name: "Local graph" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("refetches with the new filters and scopes Local graph to the open note", async () => {
    const loadGraph = vi.fn().mockResolvedValue(graph());
    render(<GraphView loadGraph={loadGraph} currentPath="Projects/Trip.md" onOpenNote={vi.fn()} />);
    await screen.findByText(/2 notes/);
    await act(async () => { fireEvent.click(screen.getByRole("switch")); });
    expect(loadGraph.mock.calls.at(-1)![0]).toMatchObject({ orphans: false });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Local graph" })); });
    expect(loadGraph.mock.calls.at(-1)![0]).toMatchObject({ focus: "Projects/Trip.md", depth: 2 });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "More depth" })); });
    expect(loadGraph.mock.calls.at(-1)![0]).toMatchObject({ depth: 3 });
  });

  it("lets the keyboard select a visible graph node and open its note", async () => {
    const onOpenNote = vi.fn();
    render(<GraphView loadGraph={vi.fn().mockResolvedValue(graph())} currentPath={null} onOpenNote={onOpenNote} />);
    const canvas = await screen.findByLabelText("Graph of 2 notes");
    expect(canvas.tabIndex).toBe(0);
    canvas.focus();

    fireEvent.keyDown(canvas, { key: "Home" });
    fireEvent.keyDown(canvas, { key: "ArrowRight" });
    expect(screen.getByRole("status").textContent).toBe("Maya selected");
    fireEvent.keyDown(canvas, { key: "Enter" });

    expect(onOpenNote).toHaveBeenCalledOnce();
    expect(onOpenNote).toHaveBeenCalledWith("People/Maya.md");
  });

  it("shows the allowlisted error copy and an honest empty state", async () => {
    const failing = vi.fn().mockRejectedValue(Object.assign(new Error("x"), { code: "unavailable" }));
    const { unmount } = render(<GraphView loadGraph={failing} currentPath={null} onOpenNote={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toBe("Brain isn't available right now.");
    unmount();
    render(<GraphView loadGraph={vi.fn().mockResolvedValue(graph({ nodes: [], edges: [] }))} currentPath={null} onOpenNote={vi.fn()} />);
    expect(await screen.findByText(/No notes to show yet/)).toBeTruthy();
  });

  it.each([{ scenario: "overlap", mayaX: 8 }, { scenario: "lateral edge", mayaX: 391 }])("keeps the selected graph title in view at the $scenario", async ({ scenario, mayaX }) => {
    const layout = vi.spyOn(graphLayout, "useGraphLayout").mockReturnValue({ positions: new Float32Array([0, 0, mayaX, 1]), settled: true });
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    const context = {
      setTransform: vi.fn(), clearRect: vi.fn(), translate: vi.fn(), scale: vi.fn(), beginPath: vi.fn(),
      moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), arc: vi.fn(), fill: vi.fn(),
      measureText: vi.fn(() => ({ width: 60 })), fillText: vi.fn<(label: string, x: number, y: number) => void>(),
    };
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    try {
      render(<GraphView loadGraph={vi.fn().mockResolvedValue(graph())} currentPath="People/Maya.md" onOpenNote={vi.fn()} />);
      await waitFor(() => expect(context.fillText).toHaveBeenCalledTimes(2));
      const maya = context.fillText.mock.calls.find(([label]) => label === "Maya");
      expect(maya).toBeDefined();
      const [, x, y] = maya!;
      expect(x - 30).toBeGreaterThanOrEqual(0);
      expect(x + 30).toBeLessThanOrEqual(800);
      if (scenario === "overlap") {
        const trip = context.fillText.mock.calls.find(([label]) => label === "Trip")!;
        expect(Math.abs(trip[2] - y)).toBeGreaterThan(12);
      }
    } finally {
      cleanup();
      getContext.mockRestore();
      width.mockRestore();
      height.mockRestore();
      layout.mockRestore();
    }
  });

  it("repaints settled graph labels when Studio Appearance changes", async () => {
    const root = document.documentElement;
    const context = {
      fillStyle: "", setTransform: vi.fn(), clearRect: vi.fn(), translate: vi.fn(), scale: vi.fn(),
      beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), arc: vi.fn(), fill: vi.fn(),
      measureText: vi.fn(() => ({ width: 24 })),
      fillText: vi.fn(function (this: { fillStyle: string }) { return this.fillStyle; }),
    };
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    const loadGraph = vi.fn().mockResolvedValue(graph());
    try {
      root.dataset.studioV2 = "";
      root.dataset.studioTheme = "light";
      render(<GraphView loadGraph={loadGraph} currentPath={null} onOpenNote={vi.fn()} />);
      const canvas = await screen.findByLabelText("Graph of 2 notes");
      canvas.parentElement!.style.setProperty("--mxb-graph-label", "#333333");
      await waitFor(() => expect(context.fillText.mock.results.at(-1)?.value).toBe("#333333"));
      await waitFor(() => expect(screen.queryByText(/arranging/)).toBeNull());
      await act(async () => { await new Promise(requestAnimationFrame); });

      canvas.parentElement!.style.setProperty("--mxb-graph-label", "#eeeeee");
      root.dataset.studioTheme = "dark";
      await waitFor(() => expect(context.fillText.mock.results.at(-1)?.value).toBe("#eeeeee"));
      expect(loadGraph).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      delete root.dataset.studioTheme;
      delete root.dataset.studioV2;
      getContext.mockRestore();
      width.mockRestore();
      height.mockRestore();
    }
  });
});
