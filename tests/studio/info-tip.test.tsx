// @vitest-environment jsdom
// Outcome: Figma 88 `Studio/Info tip` (3386:236729) gives every less-text surface one way to hide
// detail: an (i) trigger whose detail shows on hover and keyboard focus, and a "Details ▸" disclosure.
// Faults detected: a trigger with no accessible name, detail that only a mouse can reach, detail that
// can't be dismissed without moving the pointer (WCAG 1.4.13), a disclosure that doesn't expose its
// state, and Info tip styles that skip the Studio tokens.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioInfoDisclosure, StudioInfoTip } from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); vi.useRealTimers(); });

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

  it("shows on hover after the tooltip delay, and Escape dismisses it without moving focus", () => {
    vi.useFakeTimers();
    render(<StudioInfoTip label="About invites">Invites expire after 14 days.</StudioInfoTip>);
    const trigger = screen.getByRole("button", { name: "About invites" });
    const tip = screen.getByRole("tooltip", { hidden: true });
    fireEvent.mouseEnter(trigger.parentElement!);
    act(() => { vi.advanceTimersByTime(400); });
    expect(tip).toBeVisible();
    act(() => { trigger.focus(); });
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(tip).not.toBeVisible();
    expect(trigger).toHaveFocus();
  });

  it("discloses details in place and reports its state", () => {
    render(<StudioInfoDisclosure label="Details">Runs on your Main computer every weekday.</StudioInfoDisclosure>);
    const trigger = screen.getByRole("button", { name: /Details/ });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveTextContent("Details ▸");
    expect(screen.queryByText("Runs on your Main computer every weekday.")).toBeNull();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveTextContent("Details ▾");
    const region = screen.getByText("Runs on your Main computer every weekday.");
    expect(trigger).toHaveAttribute("aria-controls", region.closest("[id]")!.id);
  });

  it("styles the trigger, raised bubble and disclosure from Studio tokens only", () => {
    const css = readFileSync(path.resolve(__dirname, "../../packages/ui/src/studio/studio.css"), "utf8");
    const rule = (selector: string) => {
      const start = css.indexOf(`${selector} {`);
      expect(start, selector).toBeGreaterThan(-1);
      return css.slice(start, css.indexOf("}", start));
    };
    expect(rule(".st-infotip-trigger")).toContain("var(--studio-text-muted)");
    const bubble = rule(".st-infotip .st-tooltip");
    for (const token of ["--studio-surface-raised", "--studio-border-strong", "--studio-text-primary", "--studio-radius-sm"]) expect(bubble).toContain(token);
    expect(rule(".st-disclosure-trigger")).toContain("var(--studio-text-caption-medium)");
  });
});
