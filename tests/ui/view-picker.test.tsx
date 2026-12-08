// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_VIEW_SUMMARIES, type ViewList } from "@matrix-os/contracts/view-registry";
import { ViewPicker, createWarmHosts } from "../../packages/ui/src/view-picker";

const list: ViewList = {
  items: [
    ...BUILTIN_VIEW_SUMMARIES.map((view) => ({ ...view, enabled: view.id !== "view:matrix.win11", isDefault: view.id === "studio", state: view.id === "view:matrix.win11" ? "disabled" as const : "ready" as const })),
    { id: "view:nima-dev.agents-first", title: "Agents-first", description: "Agents on the left", icon: "agents", tier: "sandboxed", publisher: "nima-dev", publisherVerified: false, version: "0.1.0", enabled: true, isDefault: false, permissions: [], state: "ready", skin: false },
  ],
  excluded: [],
};
const handlers = () => ({ onSelect: vi.fn(), onPrewarm: vi.fn(), onBuildYourOwn: vi.fn(), onManageViews: vi.fn(), onDismiss: vi.fn() });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("ViewPicker (21.6)", () => {
  it("lists built-ins first, then enabled installed views with tier badges, then the two action rows", () => {
    render(<ViewPicker views={list} currentView="studio" {...handlers()} />);
    const options = screen.getAllByRole("option").map((option) => option.getAttribute("aria-label"));
    expect(options).toEqual([
      "Studio, Projects, terminals and chats, current view", "Canvas, Free-form workspace", "Desktop, Windows and dock",
      "XP Classic, A classic desktop skin", "Agents-first, Agents on the left",
      "Build your own view… Describe it to the Matrix agent", "Manage views Settings → Views & plugins",
    ]);
    expect(screen.getByText("First-party")).toBeTruthy();
    expect(screen.getByText("Sandboxed")).toBeTruthy();
    expect(screen.queryByText("Win11")).toBeNull();
  });

  it("is keyboard-first: arrows move, Enter picks, and the action rows are reachable", () => {
    const h = handlers();
    render(<ViewPicker views={list} currentView="studio" {...h} />);
    const box = screen.getByRole("listbox");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(h.onSelect).toHaveBeenCalledWith("canvas");
    fireEvent.keyDown(box, { key: "End" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(h.onManageViews).toHaveBeenCalled();
  });

  // Fault: a fast picker flashes a skeleton on every open.
  it("shows no skeleton before 150 ms, then one", () => {
    render(<ViewPicker views={null} loading currentView="studio" {...handlers()} />);
    act(() => { vi.advanceTimersByTime(149); });
    expect(screen.queryByLabelText("Loading installed views")).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByLabelText("Loading installed views")).toBeTruthy();
    expect(screen.getByText("Studio")).toBeTruthy();
  });

  it("prewarms only after 120 ms of hover intent", () => {
    const h = handlers();
    render(<ViewPicker views={list} currentView="studio" {...h} />);
    const canvas = screen.getByText("Canvas").closest("[role=option]")!;
    fireEvent.mouseEnter(canvas);
    act(() => { vi.advanceTimersByTime(100); });
    fireEvent.mouseLeave(canvas);
    act(() => { vi.advanceTimersByTime(200); });
    expect(h.onPrewarm).not.toHaveBeenCalled();
    fireEvent.mouseEnter(canvas);
    act(() => { vi.advanceTimersByTime(120); });
    expect(h.onPrewarm).toHaveBeenCalledWith("canvas");
  });

  it("tolerates a 300 ms pointer overshoot before dismissing", () => {
    const h = handlers();
    render(<ViewPicker views={list} currentView="studio" {...h} />);
    const box = screen.getByRole("listbox");
    fireEvent.mouseLeave(box);
    act(() => { vi.advanceTimersByTime(250); });
    fireEvent.mouseEnter(box);
    act(() => { vi.advanceTimersByTime(500); });
    expect(h.onDismiss).not.toHaveBeenCalled();
    fireEvent.mouseLeave(box);
    act(() => { vi.advanceTimersByTime(300); });
    expect(h.onDismiss).toHaveBeenCalledTimes(1);
  });

  it("keeps built-ins usable when installed views fail, and says when there are none", () => {
    const h = handlers();
    const { rerender } = render(<ViewPicker views={null} error currentView="studio" onRetry={vi.fn()} {...h} />);
    expect(screen.getByText("Couldn't load installed views")).toBeTruthy();
    expect(screen.getByText("Desktop")).toBeTruthy();
    rerender(<ViewPicker views={{ items: list.items.filter((v) => v.tier === "builtin"), excluded: [] }} currentView="studio" {...h} />);
    expect(screen.getByText("No installed views")).toBeTruthy();
  });

  it("keeps at most two warm hosts, evicting the least recent", () => {
    const warm = createWarmHosts();
    expect(warm.touch("studio")).toBeNull();
    expect(warm.touch("canvas")).toBeNull();
    expect(warm.touch("studio")).toBeNull();
    expect(warm.touch("desktop")).toBe("canvas");
    expect(warm.list()).toEqual(["studio", "desktop"]);
  });
});
