// @vitest-environment jsdom
// Hamed P0 item 11: the window frame follows the applied Appearance mode live, with Studio's chrome color
// while Studio shows and the app background otherwise.
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "../../desktop/src/renderer/src/lib/operator";
import { useAppearance } from "../../desktop/src/renderer/src/stores/appearance";
import { useNativeWindowAppearance } from "../../desktop/src/renderer/src/features/window/use-native-window-appearance";

vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async () => ({ ok: true })),
  onEvent: vi.fn(() => () => undefined),
}));

const root = document.documentElement;

function Probe() {
  useNativeWindowAppearance();
  return null;
}

function calls() {
  return vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "window:set-appearance").map(([, payload]) => payload);
}

beforeEach(() => {
  vi.mocked(invoke).mockClear();
  root.style.setProperty("--bg-app", "#fafafa");
  root.style.setProperty("--studio-surface-chrome", "#161616");
  useAppearance.setState({ resolvedMode: "light", hydrated: true });
});

afterEach(() => {
  cleanup();
  root.removeAttribute("style");
  root.removeAttribute("data-studio-active");
  useAppearance.setState({ resolvedMode: "light", hydrated: false });
});

describe("useNativeWindowAppearance", () => {
  it("sends the applied mode and the app background on mount", () => {
    render(<Probe />);
    expect(calls().at(-1)).toEqual({ mode: "light", background: "#fafafa" });
  });

  it("follows a live Appearance change and Studio's chrome while Studio shows", async () => {
    render(<Probe />);
    await act(async () => {
      root.style.setProperty("--bg-app", "#111111");
      useAppearance.setState({ resolvedMode: "dark" });
    });
    expect(calls().at(-1)).toEqual({ mode: "dark", background: "#111111" });
    await act(async () => { root.setAttribute("data-studio-active", ""); await Promise.resolve(); });
    expect(calls().at(-1)).toEqual({ mode: "dark", background: "#161616" });
  });

  it("waits for Appearance to hydrate so the window never flashes the default mode", () => {
    useAppearance.setState({ hydrated: false });
    render(<Probe />);
    expect(calls()).toHaveLength(0);
  });

  it("does not resend an unchanged appearance", async () => {
    render(<Probe />);
    await act(async () => { root.setAttribute("data-theme", "light"); await Promise.resolve(); });
    expect(calls()).toHaveLength(1);
  });
});
