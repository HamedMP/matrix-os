// @vitest-environment jsdom
// Outcome: Studio appears only when both rollout flags are on, and never on a slow or failing PostHog.
// Faults detected: one flag alone enabling Studio; a PostHog timeout leaving Studio "loading" forever;
// the root attribute surviving after the flag flips off (rollback must be a flag flip).
import React from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyStudioRootAttributes, useStudioActiveViewMarker, useStudioFlags, useStudioRootAttributes, type StudioFlags } from "@matrix-os/ui/studio";
import type { FeatureFlagListener, FeatureFlagSource } from "../../packages/ui/src/feature-flags";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function source(values: Record<string, boolean | undefined | "never">): FeatureFlagSource {
  return {
    subscribe(key: string, listener: FeatureFlagListener) {
      const value = values[key];
      if (value !== "never") queueMicrotask(() => listener(value));
      return () => undefined;
    },
  };
}

function Probe({ src, overrides, onFlags }: { src?: FeatureFlagSource; overrides?: Map<string, boolean>; onFlags: (flags: StudioFlags) => void }) {
  const flags = useStudioFlags(src, { overrides });
  onFlags(flags);
  return null;
}

async function resolve(src: FeatureFlagSource | undefined, overrides?: Map<string, boolean>) {
  let last: StudioFlags = { shell: null, firstRun: null };
  render(<Probe src={src} overrides={overrides} onFlags={(f) => { last = f; }} />);
  await act(async () => { await Promise.resolve(); });
  return last;
}

describe("useStudioFlags", () => {
  it("is on only when studio_v2 and studio_v2_shell are both on", async () => {
    expect((await resolve(source({ studio_v2: true, studio_v2_shell: true, studio_v2_first_run: false }))).shell).toBe(true);
    cleanup();
    expect((await resolve(source({ studio_v2: true, studio_v2_shell: false, studio_v2_first_run: true }))).shell).toBe(false);
    cleanup();
    expect((await resolve(source({ studio_v2: false, studio_v2_shell: true, studio_v2_first_run: true }))).shell).toBe(false);
  });

  it("first run needs its own kill switch on top of the shell flags", async () => {
    const flags = await resolve(source({ studio_v2: true, studio_v2_shell: true, studio_v2_first_run: false }));
    expect(flags).toEqual({ shell: true, firstRun: false });
  });

  it("treats a PostHog failure as off", async () => {
    expect((await resolve(source({ studio_v2: undefined, studio_v2_shell: true }))).shell).toBe(false);
  });

  it("turns off after the 4 s timeout when PostHog never answers", async () => {
    vi.useFakeTimers();
    let last: StudioFlags = { shell: null, firstRun: null };
    render(<Probe src={source({ studio_v2: "never", studio_v2_shell: "never", studio_v2_first_run: "never" })} onFlags={(f) => { last = f; }} />);
    expect(last.shell).toBeNull();
    act(() => { vi.advanceTimersByTime(3_999); });
    expect(last.shell).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(last.shell).toBe(false);
  });

  it("a local MATRIX_FLAGS override wins over PostHog", async () => {
    const flags = await resolve(source({ studio_v2: false, studio_v2_shell: false, studio_v2_first_run: false }), new Map([["studio_v2", true], ["studio_v2_shell", true]]));
    expect(flags.shell).toBe(true);
    expect(flags.firstRun).toBe(false);
  });
});

describe("fail closed", () => {
  it("is off with no PostHog source unless MATRIX_FLAGS turns it on", async () => {
    expect((await resolve(undefined)).shell).toBe(false);
    cleanup();
    expect((await resolve(undefined, new Map([["studio_v2", true], ["studio_v2_shell", true]]))).shell).toBe(true);
  });
});

describe("studio root attribute", () => {
  it("sets data-studio-v2 only while enabled and removes it on rollback", () => {
    const root = document.createElement("html");
    applyStudioRootAttributes(root, true, "dark", "vibrancy");
    expect(root.hasAttribute("data-studio-v2")).toBe(true);
    expect(root.getAttribute("data-studio-theme")).toBe("dark");
    applyStudioRootAttributes(root, false);
    expect(root.hasAttribute("data-studio-v2")).toBe(false);
    expect(root.hasAttribute("data-studio-theme")).toBe(false);
  });

  it("two holders: closing the gallery keeps Studio's attributes", () => {
    function Host({ on }: { on: boolean }) {
      useStudioRootAttributes(on);
      return null;
    }
    const studio = render(<Host on />);
    const gallery = render(<Host on />);
    gallery.unmount();
    expect(document.documentElement.hasAttribute("data-studio-v2")).toBe(true);
    studio.unmount();
    expect(document.documentElement.hasAttribute("data-studio-v2")).toBe(false);
  });

  it("keeps pointer focus separate from keyboard navigation across host and theme changes", () => {
    function Host({ theme }: { theme: "light" | "dark" }) {
      useStudioRootAttributes(true, theme);
      return null;
    }
    const root = document.documentElement;
    const host = render(<Host theme="light" />);
    const gallery = render(<Host theme="light" />);
    fireEvent.pointerDown(root);
    expect(root.hasAttribute("data-studio-pointer-focus")).toBe(true);
    gallery.unmount();
    host.rerender(<Host theme="dark" />);
    fireEvent.keyDown(root, { key: "a" });
    expect(root.hasAttribute("data-studio-pointer-focus")).toBe(true);
    fireEvent.keyDown(root, { key: "Tab", shiftKey: true });
    expect(root.hasAttribute("data-studio-pointer-focus")).toBe(false);
    fireEvent.pointerDown(root);
    expect(root.hasAttribute("data-studio-pointer-focus")).toBe(true);
    host.unmount();
    fireEvent.pointerDown(root);
    expect(root.hasAttribute("data-studio-pointer-focus")).toBe(false);
  });

  it("the hook removes the attribute when the flag flips off", () => {
    function Host({ on }: { on: boolean }) {
      useStudioRootAttributes(on);
      return null;
    }
    const { rerender } = render(<Host on />);
    expect(document.documentElement.hasAttribute("data-studio-v2")).toBe(true);
    rerender(<Host on={false} />);
    expect(document.documentElement.hasAttribute("data-studio-v2")).toBe(false);
  });
});

// Fault: `data-studio-v2` is also held in Desktop/Canvas while the flag is on (for the view picker),
// so hosted apps and Studio-only styles could not tell whether Studio itself is showing (D41).
describe("studio active-view marker", () => {
  function Studio() {
    useStudioActiveViewMarker(true);
    return null;
  }
  function ViewHost({ studio }: { studio: boolean }) {
    useStudioRootAttributes(true);
    return studio ? <Studio /> : null;
  }

  it("is on only while a Studio view is mounted, even when the feature marker stays", () => {
    const root = document.documentElement;
    const view = render(<ViewHost studio={false} />);
    expect(root.hasAttribute("data-studio-v2")).toBe(true);
    expect(root.hasAttribute("data-studio-active")).toBe(false);
    view.rerender(<ViewHost studio />);
    expect(root.hasAttribute("data-studio-active")).toBe(true);
    view.rerender(<ViewHost studio={false} />);
    expect(root.hasAttribute("data-studio-active")).toBe(false);
    expect(root.hasAttribute("data-studio-v2")).toBe(true);
    view.unmount();
  });

  it("two Studio roots: the marker stays until the last one unmounts", () => {
    const first = render(<Studio />);
    const second = render(<Studio />);
    second.unmount();
    expect(document.documentElement.hasAttribute("data-studio-active")).toBe(true);
    first.unmount();
    expect(document.documentElement.hasAttribute("data-studio-active")).toBe(false);
  });
});

// Fault: Studio followed the OS appearance while Settings → Appearance (painted as `data-theme` by
// Web useTheme and Electron applyUnifiedTheme) chose the other mode, so the shell was dark while
// hosted apps were light, and changing Appearance never reached Studio (bug item 7).
describe("studio theme follows the applied Appearance mode", () => {
  afterEach(() => {
    document.documentElement.removeAttribute("data-theme");
  });

  function Host({ on = true, material }: { on?: boolean; material?: "vibrancy" | "flat" }) {
    useStudioRootAttributes(on, undefined, material);
    return null;
  }

  it("uses the painted mode on entry, follows a live change and clears on exit", async () => {
    const root = document.documentElement;
    root.setAttribute("data-theme", "light");
    const view = render(<Host />);
    expect(root.getAttribute("data-studio-theme")).toBe("light");
    await act(async () => { root.setAttribute("data-theme", "dark"); await Promise.resolve(); });
    expect(root.getAttribute("data-studio-theme")).toBe("dark");
    await act(async () => { root.setAttribute("data-theme", "light"); await Promise.resolve(); });
    expect(root.getAttribute("data-studio-theme")).toBe("light");
    view.unmount();
    expect(root.hasAttribute("data-studio-theme")).toBe(false);
    expect(root.hasAttribute("data-studio-v2")).toBe(false);
  });

  it("falls back to the system media query until a mode is painted", () => {
    render(<Host />);
    expect(document.documentElement.hasAttribute("data-studio-v2")).toBe(true);
    expect(document.documentElement.hasAttribute("data-studio-theme")).toBe(false);
  });

  // Fault: React runs the outer view host's effect after the inner Studio root's, so the outer
  // host's default material replaced the inner root's vibrancy.
  it("an outer host without a material keeps the inner root's material", () => {
    document.documentElement.setAttribute("data-theme", "dark");
    function Outer() {
      useStudioRootAttributes(true);
      return <Host material="vibrancy" />;
    }
    const view = render(<Outer />);
    expect(document.documentElement.getAttribute("data-studio-material")).toBe("vibrancy");
    expect(document.documentElement.getAttribute("data-studio-theme")).toBe("dark");
    view.unmount();
    expect(document.documentElement.hasAttribute("data-studio-material")).toBe(false);
  });
});

// Fault: a production build listing Studio flags in MATRIX_FLAGS stays on after PostHog turns them off,
// so the kill switch cannot roll it back (Greptile #4101).
describe("productionSafeFlagOverrides", () => {
  it("production keeps only forced-off entries; dev keeps everything", async () => {
    const { parseMatrixFlagsList, productionSafeFlagOverrides } = await import("@matrix-os/contracts/studio");
    const list = new Map([["studio_v2", true], ["studio_v2_shell", true], ["studio_v2_first_run", false]]);
    expect([...productionSafeFlagOverrides(list, false)]).toEqual([["studio_v2_first_run", false]]);
    expect(productionSafeFlagOverrides(list, true)).toBe(list);
    const all = parseMatrixFlagsList("all");
    expect(productionSafeFlagOverrides(all, false).size).toBe(0);
  });
});
