// @vitest-environment jsdom
// Hamed P0 item 11: the window frame follows the applied Appearance mode live, with Studio's chrome color
// while Studio shows and the app background otherwise.
import React from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "../../desktop/src/renderer/src/lib/operator";
import { useAppearance } from "../../desktop/src/renderer/src/stores/appearance";
import { useDesktopStudioMaterial, useNativeWindowAppearance } from "../../desktop/src/renderer/src/features/window/use-native-window-appearance";

vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({
  // Main reports the effective material back; this one honours whatever was asked.
  invoke: vi.fn(async (_channel: string, payload?: { vibrancy?: boolean }) => ({ ok: true, vibrancy: payload?.vibrancy === true })),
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
  useAppearance.setState({ resolvedMode: "light", hydrated: true, translucentSidebar: true });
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
    expect(calls().at(-1)).toEqual({ mode: "light", background: "#fafafa", vibrancy: false });
  });

  // fid-settings' translucent sidebar (per device, macOS app only): the native material is asked for only while
  // Studio shows on macOS with the switch on, and Studio's chrome turns transparent only once main confirms it.
  // Faults: the material on behind the classic Desktop, left on after the switch turns off, Studio's chrome
  // staying opaque over it, or transparent over a window without it (the signed-out P0).
  it("asks for the macOS sidebar material only while Studio shows with the switch on, and Studio follows main", async () => {
    const platform = Object.getOwnPropertyDescriptor(navigator, "platform");
    Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
    try {
      const { result } = renderHook(() => { useNativeWindowAppearance(); return useDesktopStudioMaterial(); });
      await act(async () => { await Promise.resolve(); });
      expect(calls().at(-1)).toMatchObject({ vibrancy: false });
      expect(result.current).toBe("flat");
      await act(async () => { root.setAttribute("data-studio-active", ""); await Promise.resolve(); });
      expect(calls().at(-1)).toEqual({ mode: "light", background: "#161616", vibrancy: true });
      expect(result.current).toBe("vibrancy");
      await act(async () => { useAppearance.setState({ translucentSidebar: false }); });
      expect(calls().at(-1)).toMatchObject({ vibrancy: false });
      expect(result.current).toBe("flat");
    } finally {
      if (platform) Object.defineProperty(navigator, "platform", platform);
      else delete (navigator as { platform?: string }).platform;
    }
  });

  it("keeps Studio flat when main can't turn the material on, and off macOS never asks", async () => {
    vi.mocked(invoke).mockImplementation(async () => ({ ok: true, vibrancy: false }));
    try {
      const { result } = renderHook(() => { useNativeWindowAppearance(); return useDesktopStudioMaterial(); });
      await act(async () => { root.setAttribute("data-studio-active", ""); await Promise.resolve(); });
      expect(calls().at(-1)).toMatchObject({ vibrancy: false });
      expect(result.current).toBe("flat");
    } finally {
      vi.mocked(invoke).mockImplementation(async (_channel: string, payload?: { vibrancy?: boolean }) => ({ ok: true, vibrancy: payload?.vibrancy === true }));
    }
  });

  it("follows a live Appearance change and Studio's chrome while Studio shows", async () => {
    render(<Probe />);
    await act(async () => {
      root.style.setProperty("--bg-app", "#111111");
      useAppearance.setState({ resolvedMode: "dark" });
    });
    expect(calls().at(-1)).toEqual({ mode: "dark", background: "#111111", vibrancy: false });
    await act(async () => { root.setAttribute("data-studio-active", ""); await Promise.resolve(); });
    expect(calls().at(-1)).toEqual({ mode: "dark", background: "#161616", vibrancy: false });
  });

  it("waits for Appearance to hydrate so the window never flashes the default mode", () => {
    useAppearance.setState({ hydrated: false });
    render(<Probe />);
    expect(calls()).toHaveLength(0);
  });

  // The Windows caption buttons sit on a native overlay: it takes Studio's chrome (palette-aware) while
  // Studio shows, so the buttons never sit on a stripe of the Desktop palette.
  it("recolours the Windows titlebar overlay with Studio's chrome while Studio shows", async () => {
    const platform = Object.getOwnPropertyDescriptor(navigator, "platform");
    Object.defineProperty(navigator, "platform", { configurable: true, value: "Win32" });
    try {
      root.style.setProperty("--bg-sunken", "#f3f2f2");
      root.style.setProperty("--text-primary", "#242323");
      root.style.setProperty("--studio-text-primary", "#f0f0f0");
      render(<Probe />);
      const overlays = () => vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "window:set-titlebar-overlay").map(([, payload]) => payload);
      expect(overlays().at(-1)).toEqual({ color: "#f3f2f2", symbolColor: "#242323" });
      await act(async () => { root.setAttribute("data-studio-active", ""); await Promise.resolve(); });
      expect(overlays().at(-1)).toEqual({ color: "#161616", symbolColor: "#f0f0f0" });
    } finally {
      if (platform) Object.defineProperty(navigator, "platform", platform);
      else delete (navigator as { platform?: string }).platform;
    }
  });

  it("leaves the titlebar overlay alone outside Windows and in a Windows terminal window", () => {
    render(<Probe />);
    cleanup();
    const platform = Object.getOwnPropertyDescriptor(navigator, "platform");
    Object.defineProperty(navigator, "platform", { configurable: true, value: "Win32" });
    window.history.replaceState(null, "", "/?window=terminal");
    try {
      render(<Probe />);
    } finally {
      window.history.replaceState(null, "", "/");
      if (platform) Object.defineProperty(navigator, "platform", platform);
      else delete (navigator as { platform?: string }).platform;
    }
    expect(vi.mocked(invoke).mock.calls.some(([channel]) => channel === "window:set-titlebar-overlay")).toBe(false);
  });

  it("does not resend an unchanged appearance", async () => {
    render(<Probe />);
    await act(async () => { root.setAttribute("data-theme", "light"); await Promise.resolve(); });
    expect(calls()).toHaveLength(1);
  });
});
