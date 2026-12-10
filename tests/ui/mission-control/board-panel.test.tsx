// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  MissionBoardPanel, createMissionFixtureClient, setMissionClientResolver, useMissionBoardCount,
} from "../../../packages/ui/src/mission-control/index.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
  Element.prototype.scrollIntoView ??= vi.fn();
  Element.prototype.hasPointerCapture ??= vi.fn(() => false);
});
let undo: (() => void) | null = null;
afterEach(() => { cleanup(); undo?.(); undo = null; });

function Count({ computerId }: { computerId?: string }) {
  const count = useMissionBoardCount(computerId);
  return <span data-testid="count">{count === null ? "none" : String(count)}</span>;
}

describe("Agents › Board tab (Figma 90.1): the Board without its own page chrome", () => {
  it("renders the fleet strip and goal rows with no Agents heading or mission tabs, and opens a goal sheet", async () => {
    const client = createMissionFixtureClient({ now });
    undo = setMissionClientResolver(() => client);
    render(<MissionBoardPanel />);
    expect((await screen.findAllByTestId("board-row")).length).toBeGreaterThan(0);
    expect(screen.getByTestId("fleet-strip")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Agents" })).toBeNull();
    expect(screen.queryByRole("tab", { name: /Running/ })).toBeNull();
    fireEvent.click(screen.getByText("WS-9 Desktop, files, browser"));
    expect(await screen.findByTestId("goal-drawer")).toBeTruthy();
  });

  it("gives the tab badge the program's goal count, and null when the Board is unavailable", async () => {
    const client = createMissionFixtureClient({ now });
    undo = setMissionClientResolver(() => client);
    const { unmount } = render(<Count />);
    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("17"));
    unmount();
    undo?.();
    undo = setMissionClientResolver(() => null);
    render(<Count />);
    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("none"));
  });
});
