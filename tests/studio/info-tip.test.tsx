// @vitest-environment jsdom
// Outcome: Figma 88 `Studio/Info tip` (3386:236729) gives every less-text surface one way to hide
// detail: an (i) trigger whose detail shows on hover and keyboard focus, and a "Details ▸" disclosure.
// Faults detected: a trigger with no accessible name; detail that only a mouse can reach; a bubble
// that can't wrap, opens on the wrong side, or is clipped by a scrolling page; detail that can't be
// dismissed, hovered or kept (WCAG 1.4.13); one Escape closing both the tip and its dialog; a
// disclosure whose name or controls are wrong; and Info tip styles that skip the Studio tokens.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InfoDisclosure, InfoTip, StudioInfoDisclosure, StudioInfoTip } from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

function placeTrigger(trigger: HTMLElement, left: number) {
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({ left, right: left + 16, top: 100, bottom: 116, width: 16, height: 16, x: left, y: 100, toJSON: () => ({}) } as DOMRect);
}

describe("Studio Info tip (Figma 88, 3386:236729)", () => {
  it("names the trigger and shows its detail on keyboard focus, linked for assistive tech", () => {
    render(<StudioInfoTip label="About invites">Invites expire after 14 days.</StudioInfoTip>);
    const trigger = screen.getByRole("button", { name: "About invites" });
    const tip = screen.getByRole("tooltip", { hidden: true });
    expect(tip).toHaveTextContent("Invites expire after 14 days.");
    expect(trigger).toHaveAttribute("aria-describedby", tip.id);
    expect(tip).not.toBeVisible();
    act(() => { trigger.focus(); });
    expect(tip).toBeVisible();
  });

  it("opens beside the icon like Figma's hover state, outside any clipping page, and can wrap", () => {
    render(<div style={{ overflow: "auto" }} data-testid="page"><StudioInfoTip label="About invites">Invites expire after 14 days.</StudioInfoTip></div>);
    const trigger = screen.getByRole("button", { name: "About invites" });
    placeTrigger(trigger, 200);
    act(() => { trigger.focus(); });
    const tip = screen.getByRole("tooltip");
    expect(screen.getByTestId("page")).not.toContainElement(tip);
    expect(tip).toHaveAttribute("data-side", "right");
    expect(tip.style.left).toBe("224px");
    expect(tip.style.whiteSpace).toBe("");
  });

  it("flips to the left when the right edge has no room", () => {
    render(<StudioInfoTip label="About invites">Invites expire after 14 days.</StudioInfoTip>);
    const trigger = screen.getByRole("button", { name: "About invites" });
    placeTrigger(trigger, window.innerWidth - 40);
    act(() => { trigger.focus(); });
    expect(screen.getByRole("tooltip")).toHaveAttribute("data-side", "left");
  });

  it("shows on hover after a delay, stays while the pointer moves onto it, and hides after leaving both", () => {
    vi.useFakeTimers();
    render(<StudioInfoTip label="About invites">Invites expire after 14 days.</StudioInfoTip>);
    const trigger = screen.getByRole("button", { name: "About invites" });
    const tip = screen.getByRole("tooltip", { hidden: true });
    fireEvent.mouseEnter(trigger);
    act(() => { vi.advanceTimersByTime(400); });
    expect(tip).toBeVisible();
    fireEvent.mouseLeave(trigger);
    fireEvent.mouseEnter(tip);
    act(() => { vi.advanceTimersByTime(400); });
    expect(tip).toBeVisible();
    fireEvent.mouseLeave(tip);
    act(() => { vi.advanceTimersByTime(400); });
    expect(tip).not.toBeVisible();
  });

  it("Escape dismisses a hover-opened tip without closing its container, and keeps focus", () => {
    vi.useFakeTimers();
    const onContainerEscape = vi.fn();
    render(
      <div onKeyDown={(event) => { if (event.key === "Escape") onContainerEscape(); }}>
        <StudioInfoTip label="About invites">Invites expire after 14 days.</StudioInfoTip>
      </div>,
    );
    const trigger = screen.getByRole("button", { name: "About invites" });
    const tip = screen.getByRole("tooltip", { hidden: true });
    fireEvent.mouseEnter(trigger);
    act(() => { vi.advanceTimersByTime(400); });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(tip).not.toBeVisible();

    act(() => { trigger.focus(); });
    expect(tip).toBeVisible();
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(tip).not.toBeVisible();
    expect(trigger).toHaveFocus();
    expect(onContainerEscape).not.toHaveBeenCalled();
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(onContainerEscape).toHaveBeenCalledTimes(1);
  });

  it("discloses details in place and reports its state", () => {
    render(<StudioInfoDisclosure label="Details">Runs on your Main computer every weekday.</StudioInfoDisclosure>);
    const trigger = screen.getByRole("button", { name: "Details" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).not.toHaveAttribute("aria-controls");
    expect(screen.queryByText("Runs on your Main computer every weekday.")).toBeNull();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const region = document.getElementById(trigger.getAttribute("aria-controls")!)!;
    expect(region).toBeVisible();
    expect(region).toHaveTextContent("Runs on your Main computer every weekday.");
    fireEvent.click(trigger);
    expect(screen.queryByText("Runs on your Main computer every weekday.")).toBeNull();
  });

  it("keeps WS-3's InfoTip and InfoDisclosure names on the same implementation", async () => {
    render(<><InfoTip label="About Supervised">Matrix asks before it changes files.</InfoTip><InfoDisclosure>Each computer keeps its own files.</InfoDisclosure></>);
    const trigger = screen.getByRole("button", { name: "About Supervised" });
    act(() => { trigger.focus(); });
    expect(screen.getByRole("tooltip")).toHaveTextContent("Matrix asks before it changes files.");
    expect(trigger).toHaveAttribute("aria-describedby", screen.getByRole("tooltip").id);
    const toggle = screen.getByRole("button", { name: "Details" });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Each computer keeps its own files.")).toBeVisible();
  });

  it("styles the trigger, raised bubble and disclosure from Studio tokens only", () => {
    const css = readFileSync(path.resolve(__dirname, "../../packages/ui/src/studio/studio.css"), "utf8");
    const rule = (selector: string) => {
      const start = css.indexOf(`${selector} {`);
      expect(start, selector).toBeGreaterThan(-1);
      return css.slice(start, css.indexOf("}", start));
    };
    expect(rule(".st-infotip-trigger")).toContain("var(--studio-text-muted)");
    // WCAG 2.5.8: the 16 px icon gets a 24 px target.
    expect(rule(".st-infotip-trigger::before")).toContain("inset: -4px");
    const bubble = rule(".st-infotip-bubble");
    for (const token of ["--studio-surface-raised", "--studio-border-strong", "--studio-text-primary", "--studio-radius-sm", "--studio-text-small"]) expect(bubble).toContain(token);
    expect(bubble).toContain("white-space: normal");
    expect(bubble).toContain("max-width: 260px");
    expect(rule(".st-disclosure-trigger")).toContain("var(--studio-text-caption-medium)");
  });
});
