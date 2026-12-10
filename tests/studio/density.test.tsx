// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_STUDIO_DENSITY, STUDIO_DENSITIES, resetStudioDensityForTests, useStudioDensity, useStudioRootAttributes,
} from "../../packages/ui/src/studio/index";

// Settings › Appearance › Layout › Density (Figma 3g.13, 3050:12963). User outcome: the density the
// owner picks resizes rows, tabs and controls in every view, survives a reload, and the default keeps
// Studio exactly as Figma draws it. Faults caught: the attribute set for the default (Figma drifts),
// a choice lost on reload, a broken stored value or a storage that throws taking the view down.
const root = document.documentElement;

beforeEach(() => {
  window.localStorage.clear();
  resetStudioDensityForTests();
});

afterEach(() => {
  cleanup();
  root.removeAttribute("data-studio-density");
  vi.restoreAllMocks();
});

function Shell() {
  useStudioRootAttributes(true);
  return null;
}

describe("Studio density", () => {
  it("offers the Figma density first and uses it by default without marking the root", () => {
    expect(STUDIO_DENSITIES[0]!.id).toBe(DEFAULT_STUDIO_DENSITY);
    render(<Shell />);
    expect(root.hasAttribute("data-studio-v2")).toBe(true);
    expect(root.hasAttribute("data-studio-density")).toBe(false);
  });

  it("applies a chosen density to the whole view and keeps it after a reload", () => {
    render(<Shell />);
    const { result } = renderHook(() => useStudioDensity());
    act(() => result.current[1]("comfortable"));
    expect(result.current[0]).toBe("comfortable");
    expect(root.getAttribute("data-studio-density")).toBe("comfortable");

    cleanup();
    resetStudioDensityForTests();
    render(<Shell />);
    expect(root.getAttribute("data-studio-density")).toBe("comfortable");

    const again = renderHook(() => useStudioDensity());
    act(() => again.result.current[1](DEFAULT_STUDIO_DENSITY));
    expect(root.hasAttribute("data-studio-density")).toBe(false);
  });

  it("falls back to the default for an unknown stored value", () => {
    window.localStorage.setItem("matrix.studio.density", "huge");
    resetStudioDensityForTests();
    render(<Shell />);
    expect(root.hasAttribute("data-studio-density")).toBe(false);
  });

  it("keeps working in memory where storage throws (sandboxed documents)", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    resetStudioDensityForTests();
    render(<Shell />);
    const { result } = renderHook(() => useStudioDensity());
    act(() => result.current[1]("spacious"));
    expect(root.getAttribute("data-studio-density")).toBe("spacious");
  });

  it("follows a density chosen in another window", () => {
    render(<Shell />);
    const { result } = renderHook(() => useStudioDensity());
    act(() => {
      window.localStorage.setItem("matrix.studio.density", "spacious");
      window.dispatchEvent(new StorageEvent("storage", { key: "matrix.studio.density", newValue: "spacious" }));
    });
    expect(result.current[0]).toBe("spacious");
    expect(root.getAttribute("data-studio-density")).toBe("spacious");
  });

  it("sizes Studio rows and controls from the density tokens, at Figma's 28px by default", () => {
    const rule = (file: string, selector: string) => {
      const css = readFileSync(`packages/ui/src/${file}`, "utf8");
      const at = css.indexOf(`${selector} {`);
      return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
    };
    const cases: Array<[string, string, "row" | "control" | "tab"]> = [
      ["studio/shell/shell.css", ".st-shortcut-row", "row"],
      ["studio/shell/shell.css", ".st-apps-header > .st-apps-search", "control"],
      ["source-control/source-control.css", ".st-sc-panel-row", "row"],
      ["agents/agents-page.css", ".agents-page-header", "row"],
      ["mission-control/mission-control.css", ".mc-row", "row"],
      ["studio/primitives/chat-transcript.css", ".st-approval-btn", "control"],
      ["store/store.css", "[data-studio-v2] .mxst-searchbox", "control"],
    ];
    for (const [file, selector, token] of cases) {
      expect(rule(file, selector), `${file} ${selector}`).toContain(`var(--studio-size-${token}, 28px)`);
    }
  });

  it("grows rows, tabs and controls past Figma for each roomier density", () => {
    const css = readFileSync("packages/ui/src/studio/studio.css", "utf8");
    const px = (density: string, token: string) => {
      const block = css.match(new RegExp(`\\[data-studio-density="${density}"\\][^{]*\\{([^}]*)\\}`))?.[1] ?? "";
      return Number(block.match(new RegExp(`--studio-${token}:\\s*(\\d+)px`))?.[1] ?? NaN);
    };
    for (const token of ["size-row", "size-control", "size-tab"]) {
      expect(px("comfortable", token)).toBeGreaterThan(28);
      expect(px("spacious", token)).toBeGreaterThan(px("comfortable", token));
    }
  });
});
