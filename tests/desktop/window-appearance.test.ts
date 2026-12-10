// @vitest-environment jsdom
// Hamed P0 (bugs/electron-studio-hosted-apps.md item 11): the macOS window frame and background stayed
// light while the app was dark. The renderer sends the applied Appearance mode and painted chrome color;
// main sets nativeTheme.themeSource and every window's background from it, live.
import { describe, expect, it, vi } from "vitest";
import { WINDOW_APPEARANCE_INVOKE, cssColorToHex } from "../../desktop/src/shared/window-appearance";
import { applyWindowAppearance } from "../../desktop/src/main/platform/window-appearance";

const request = WINDOW_APPEARANCE_INVOKE["window:set-appearance"].request;

describe("window appearance contract", () => {
  it("accepts only light/dark and a 6-digit hex background", () => {
    expect(request.safeParse({ mode: "dark", background: "#0c0c0c" }).success).toBe(true);
    expect(request.safeParse({ mode: "system", background: "#0c0c0c" }).success).toBe(false);
    expect(request.safeParse({ mode: "dark", background: "red" }).success).toBe(false);
    expect(request.safeParse({ mode: "dark", background: "#0c0c0c", extra: 1 }).success).toBe(false);
  });

  it("converts painted CSS colors to hex and rejects anything else", () => {
    expect(cssColorToHex("rgb(12, 12, 12)")).toBe("#0c0c0c");
    expect(cssColorToHex("rgba(255, 255, 255, 1)")).toBe("#ffffff");
    expect(cssColorToHex(" #FAFAFA ")).toBe("#fafafa");
    expect(cssColorToHex("#fff")).toBe("#ffffff");
    expect(cssColorToHex("var(--x)")).toBeNull();
    expect(cssColorToHex("")).toBeNull();
  });
});

describe("applyWindowAppearance", () => {
  it("sets the native theme and every live window's background", () => {
    const theme = { themeSource: "system" as "system" | "light" | "dark" };
    const live = { isDestroyed: () => false, setBackgroundColor: vi.fn() };
    const gone = { isDestroyed: () => true, setBackgroundColor: vi.fn() };
    applyWindowAppearance({ mode: "dark", background: "#0c0c0c" }, { nativeTheme: theme, windows: () => [live, gone] });
    expect(theme.themeSource).toBe("dark");
    expect(live.setBackgroundColor).toHaveBeenCalledWith("#0c0c0c");
    expect(gone.setBackgroundColor).not.toHaveBeenCalled();
  });

  // fid-settings' translucent sidebar (macOS app only): the native sidebar material shows behind Studio's
  // transparent rail, titlebar and status bar. Faults: material on without a transparent background (it never
  // shows), material left on after the switch turns off, or setVibrancy called off macOS.
  it("turns the macOS sidebar material on with a transparent background, and off with the painted color", () => {
    const theme = { themeSource: "system" as "system" | "light" | "dark" };
    const win = { isDestroyed: () => false, setBackgroundColor: vi.fn(), setVibrancy: vi.fn() };
    const deps = { nativeTheme: theme, windows: () => [win], platform: "darwin" as NodeJS.Platform };
    expect(applyWindowAppearance({ mode: "dark", background: "#0c0c0c", vibrancy: true }, deps)).toBe(true);
    expect(win.setVibrancy).toHaveBeenLastCalledWith("sidebar");
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith("#00000000");
    expect(applyWindowAppearance({ mode: "dark", background: "#0c0c0c", vibrancy: false }, deps)).toBe(false);
    expect(win.setVibrancy).toHaveBeenLastCalledWith(null);
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith("#0c0c0c");
  });

  it("keeps the painted background and never calls setVibrancy off macOS", () => {
    const theme = { themeSource: "system" as "system" | "light" | "dark" };
    const win = { isDestroyed: () => false, setBackgroundColor: vi.fn(), setVibrancy: vi.fn() };
    const on = { mode: "light" as const, background: "#fafafa", vibrancy: true };
    expect(applyWindowAppearance(on, { nativeTheme: theme, windows: () => [win], platform: "linux" })).toBe(false);
    expect(win.setVibrancy).not.toHaveBeenCalled();
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith("#fafafa");
    expect(request.safeParse(on).success).toBe(true);
    expect(request.safeParse({ ...on, vibrancy: "yes" }).success).toBe(false);
  });
});
