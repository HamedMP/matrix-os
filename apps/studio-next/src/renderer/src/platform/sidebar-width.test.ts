import { describe, expect, it } from "vitest";
import { clampSidebarWidth, dragSidebarWidth, restoreSidebarWidth, SIDEBAR_WIDTH, sidebarWidthForKey } from "./sidebar-width";

describe("sidebar width bounds", () => {
  it("defaults to Figma's 260 px column and allows 220-480 px", () => {
    expect(SIDEBAR_WIDTH).toEqual({ min: 220, max: 480, default: 260, step: 16 });
  });

  it("clamps to the bounds and rounds to whole pixels", () => {
    expect(clampSidebarWidth(100)).toBe(220);
    expect(clampSidebarWidth(9000)).toBe(480);
    expect(clampSidebarWidth(301.6)).toBe(302);
    expect(clampSidebarWidth(260)).toBe(260);
  });

  it("falls back to the default for values that are not a width", () => {
    expect(clampSidebarWidth(Number.NaN)).toBe(260);
    expect(clampSidebarWidth(Number.POSITIVE_INFINITY)).toBe(260);
  });
});

describe("dragging the handle", () => {
  it("follows the pointer from where the drag started, inside the bounds", () => {
    expect(dragSidebarWidth(260, 300, 340)).toBe(300);
    expect(dragSidebarWidth(260, 300, 250)).toBe(220);
    expect(dragSidebarWidth(400, 100, 900)).toBe(480);
  });
});

describe("keyboard on the separator", () => {
  it("moves 16 px per arrow press and stops at the bounds", () => {
    expect(sidebarWidthForKey(260, "ArrowRight")).toBe(276);
    expect(sidebarWidthForKey(260, "ArrowLeft")).toBe(244);
    expect(sidebarWidthForKey(230, "ArrowLeft")).toBe(220);
    expect(sidebarWidthForKey(475, "ArrowRight")).toBe(480);
  });

  it("jumps to the bounds with Home/End and resets with Enter", () => {
    expect(sidebarWidthForKey(300, "Home")).toBe(220);
    expect(sidebarWidthForKey(300, "End")).toBe(480);
    expect(sidebarWidthForKey(300, "Enter")).toBe(260);
  });

  it("ignores every other key so typing and Tab keep working", () => {
    expect(sidebarWidthForKey(300, "Tab")).toBeNull();
    expect(sidebarWidthForKey(300, "ArrowUp")).toBeNull();
    expect(sidebarWidthForKey(300, "a")).toBeNull();
  });
});

describe("restoring a saved width", () => {
  it("keeps a saved width, clamped to today's bounds", () => {
    expect(restoreSidebarWidth(320)).toBe(320);
    expect(restoreSidebarWidth(1200)).toBe(480);
    expect(restoreSidebarWidth(12)).toBe(220);
  });

  it("drops anything the shell could not have written", () => {
    expect(restoreSidebarWidth(undefined)).toBeUndefined();
    expect(restoreSidebarWidth("320")).toBeUndefined();
    expect(restoreSidebarWidth(Number.NaN)).toBeUndefined();
    expect(restoreSidebarWidth({ width: 320 })).toBeUndefined();
  });
});
