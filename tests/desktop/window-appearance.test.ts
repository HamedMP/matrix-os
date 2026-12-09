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
});
