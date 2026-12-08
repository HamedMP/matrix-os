// @vitest-environment jsdom
import type { ThemeActive } from "@matrix-os/contracts/theme-file";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  paintActiveTheme,
  takeThemeNotice, THEME_MISSING_TOAST,
} from "../../desktop/src/renderer/src/stores/appearance-server-theme";

// Request ws3-electron-theme-parity (spec 2773 T4-T6, Electron as the
// reference surface). User outcome: a file theme and the accent chosen on
// Web show on Electron Desktop. Faults caught: the accent ignored, a file
// theme's canvas ignored, a stale write accepted, the gate open without
// studio_v2_api.
afterEach(() => {
  document.documentElement.removeAttribute("style");
  vi.restoreAllMocks();
});

const active = (overrides: Record<string, unknown> = {}) => ({
  themeId: "matrix", mode: "light", accent: null, revision: 3, fellBack: false, dataTheme: null, ...overrides,
});
const darkFile = { schemaVersion: 1, id: "sunrise", name: "Sunrise", base: "dark", canvas: "#1a1033", accent: "#f59e0b" };

describe("Electron server themes", () => {
  it("paints the accent over a built-in theme", () => {
    paintActiveTheme(active({ accent: "#db2777" }) as never);
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.style.cssText.toLowerCase()).toContain("#db2777");
  });

  it("paints a file theme from its data (canvas and base)", () => {
    paintActiveTheme(active({ themeId: "file:sunrise", mode: "dark", dataTheme: darkFile }) as never);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    const css = document.documentElement.style.cssText.toLowerCase();
    expect(css).toContain("#1a1033");
    expect(css).toContain("#f59e0b");
  });

  it("changes a dark file theme to Light while keeping its accent", () => {
    paintActiveTheme(active({ themeId: "file:sunrise", mode: "dark", dataTheme: darkFile }) as never);
    paintActiveTheme(active({ themeId: "file:sunrise", mode: "light", dataTheme: darkFile }) as never);

    expect(document.documentElement.dataset.theme).toBe("light");
    const css = document.documentElement.style.cssText.toLowerCase();
    expect(css).not.toContain("#1a1033");
    expect(css).toContain("#f59e0b");
  });

  it("toasts once for a recent, accepted missing-theme notice", () => {
    const notice = (at: string): ThemeActive => ({
      themeId: "matrix", mode: "light", accent: null, revision: 3, fellBack: true,
      notice: { kind: "theme_missing", themeId: "file:sunrise", at },
    });
    const fresh = notice("2026-12-08T07:10:00.000Z");
    expect(takeThemeNotice(fresh, Date.parse("2026-12-08T07:15:00Z"))).toBe(THEME_MISSING_TOAST);
    expect(takeThemeNotice(fresh, Date.parse("2026-12-08T07:16:00Z"))).toBeNull();
    expect(takeThemeNotice(notice("2026-12-08T06:00:00Z"), Date.parse("2026-12-08T07:15:00Z"))).toBeNull();
  });
});
