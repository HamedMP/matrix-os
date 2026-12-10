// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_STUDIO_TEXT_SIZE, STUDIO_TEXT_SIZES, resetStudioTextSizeForTests, useStudioRootAttributes, useStudioTextSize,
} from "../../packages/ui/src/studio/index";

// Settings › Appearance › Layout › Text size (Figma 3g.13, 3050:12963 shows "13 px"). User outcome: the
// size the owner picks scales Studio text everywhere and survives a reload; 13 px keeps Figma's type
// exactly. Faults caught: the default marking the root (Figma drifts), a choice lost on reload, a size
// that moves only some text styles.
const root = document.documentElement;

beforeEach(() => {
  window.localStorage.clear();
  resetStudioTextSizeForTests();
});

afterEach(() => {
  cleanup();
  root.removeAttribute("data-studio-text-size");
});

function Shell() {
  useStudioRootAttributes(true);
  return null;
}

describe("Studio text size", () => {
  it("offers 12 to 16 px with Figma's 13 px as the unmarked default", () => {
    expect(STUDIO_TEXT_SIZES.map((option) => option.label)).toEqual(["12 px", "13 px", "14 px", "15 px", "16 px"]);
    expect(DEFAULT_STUDIO_TEXT_SIZE).toBe("13");
    render(<Shell />);
    expect(root.hasAttribute("data-studio-text-size")).toBe(false);
  });

  it("applies a chosen size and keeps it after a reload", () => {
    render(<Shell />);
    const { result } = renderHook(() => useStudioTextSize());
    act(() => result.current[1]("15"));
    expect(root.getAttribute("data-studio-text-size")).toBe("15");

    cleanup();
    resetStudioTextSizeForTests();
    render(<Shell />);
    expect(root.getAttribute("data-studio-text-size")).toBe("15");
    const again = renderHook(() => useStudioTextSize());
    act(() => again.result.current[1](DEFAULT_STUDIO_TEXT_SIZE));
    expect(root.hasAttribute("data-studio-text-size")).toBe(false);
  });

  it("moves every Studio text style by the chosen size, only while a size is chosen", () => {
    const css = readFileSync("packages/ui/src/studio/studio.css", "utf8");
    const tokens = readFileSync("packages/brand/src/studio/tokens.css", "utf8");
    const styles = [...new Set([...tokens.matchAll(/--studio-text-([a-z0-9-]+):\s*\d{3} \d+px\//g)].map((m) => m[1]!))];
    expect(styles.length).toBeGreaterThan(10);
    const scaled = css.match(/\[data-studio-v2\]\[data-studio-text-size\]\s*\{([^}]*)\}/)?.[1] ?? "";
    for (const style of styles) {
      expect(scaled, style).toMatch(new RegExp(`--studio-text-${style}:[^;]*var\\(--studio-text-delta\\)`));
    }
    const delta = (size: string) => css.match(new RegExp(`\\[data-studio-text-size="${size}"\\][^{]*\\{[^}]*--studio-text-delta:\\s*(-?\\d+)px`))?.[1];
    expect(["12", "14", "15", "16"].map(delta)).toEqual(["-1", "1", "2", "3"]);
  });
});
