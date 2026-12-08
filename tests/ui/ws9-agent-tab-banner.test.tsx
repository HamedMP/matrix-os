// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentTabBanner } from "../../packages/ui/src/browser-app/AgentTabBanner";

/**
 * WS-9 C4 (spec 2787 B-9, Figma 20.3): an agent's tab shows an "Agent" badge, is observe-only
 * by default, and Take control pauses the agent until the owner hands it back.
 */
describe("Agent tab banner", () => {
  afterEach(cleanup);

  it("marks an agent's tab and offers Take control while you observe", () => {
    const takeControl = vi.fn();
    render(<AgentTabBanner phase="agent" computerName="Main computer" onTakeControl={takeControl} onHandBack={() => {}} />);
    expect(screen.getByText("Agent")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("An agent is using this tab on Main computer");
    expect(screen.getByRole("status").textContent).toContain("You're observing");
    fireEvent.click(screen.getByRole("button", { name: "Take control" }));
    expect(takeControl).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Hand back" })).toBeNull();
  });

  it("says when you have control and hands it back", () => {
    const handBack = vi.fn();
    render(<AgentTabBanner phase="human" computerName="Main computer" onTakeControl={() => {}} onHandBack={handBack} />);
    expect(screen.getByRole("status").textContent).toContain("You have control · the agent is paused");
    fireEvent.click(screen.getByRole("button", { name: "Hand back" }));
    expect(handBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Take control" })).toBeNull();
  });

  it("shows the in-between phases without actions", () => {
    const { rerender } = render(<AgentTabBanner phase="pausing" computerName="Main computer" onTakeControl={() => {}} onHandBack={() => {}} />);
    expect(screen.getByRole("status").textContent).toContain("Pausing the agent…");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    rerender(<AgentTabBanner phase="resuming" computerName="Main computer" onTakeControl={() => {}} onHandBack={() => {}} />);
    expect(screen.getByRole("status").textContent).toContain("Handing back to the agent…");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("disables its action while a request is in flight, and says when control is unavailable", () => {
    const { rerender } = render(<AgentTabBanner phase="agent" computerName="Main computer" busy onTakeControl={() => {}} onHandBack={() => {}} />);
    expect((screen.getByRole("button", { name: "Take control" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<AgentTabBanner phase="unavailable" computerName="Main computer" onTakeControl={() => {}} onHandBack={() => {}} />);
    expect(screen.getByRole("status").textContent).toContain("Agent control isn't available on Main computer");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("offers Take control on a paused agent too", () => {
    render(<AgentTabBanner phase="paused" computerName="Main computer" onTakeControl={() => {}} onHandBack={() => {}} />);
    expect(screen.getByRole("status").textContent).toContain("The agent is paused");
    expect(screen.getByRole("button", { name: "Take control" })).toBeTruthy();
  });
});
