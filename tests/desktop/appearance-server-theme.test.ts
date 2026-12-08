// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ThemeRevisionConflict,
  applyActiveTheme,
  paintActiveTheme,
  readActiveTheme,
  serverThemesEnabled,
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
  it("is on only with studio_v2 and studio_v2_api", () => {
    expect(serverThemesEnabled("studio_v2,studio_v2_api")).toBe(true);
    expect(serverThemesEnabled("all")).toBe(true);
    expect(serverThemesEnabled("all,-studio_v2_api")).toBe(false);
    expect(serverThemesEnabled("studio_v2_api")).toBe(false);
    expect(serverThemesEnabled(undefined)).toBe(false);
  });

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

  it("reads and writes through the themes ops, and reports a stale revision", async () => {
    const post = vi.fn(async (path: string) => {
      if (path === "/api/v1/themes.active") return active();
      throw Object.assign(new Error("conflict"), { httpStatus: 409 });
    });
    expect((await readActiveTheme({ post } as never)).revision).toBe(3);
    await expect(applyActiveTheme({ post } as never, { baseRevision: 2, themeId: "paper" })).rejects.toBeInstanceOf(ThemeRevisionConflict);
    expect(post).toHaveBeenLastCalledWith("/api/v1/themes.apply", { baseRevision: 2, themeId: "paper" }, { timeoutMs: 10_000 });
  });
});

describe("deleted theme notice (WS-2 1ce0067f3c)", () => {
  it("toasts once while the notice is under 10 minutes old", async () => {
    const { readActiveTheme: read, takeThemeNotice, THEME_MISSING_TOAST } = await import("../../desktop/src/renderer/src/stores/appearance-server-theme");
    const at = "2026-12-08T07:10:00.000Z";
    const post = vi.fn(async () => ({ ...active(), notice: { kind: "theme_missing", themeId: "file:sunrise", at } }));
    await read({ post } as never);
    expect(takeThemeNotice(Date.parse("2026-12-08T07:15:00.000Z"))).toBe(THEME_MISSING_TOAST);
    await read({ post } as never);
    expect(takeThemeNotice(Date.parse("2026-12-08T07:16:00.000Z"))).toBeNull();
    const stale = vi.fn(async () => ({ ...active(), notice: { kind: "theme_missing", themeId: "file:x", at: "2026-12-08T06:00:00.000Z" } }));
    await read({ post: stale } as never);
    expect(takeThemeNotice(Date.parse("2026-12-08T07:15:00.000Z"))).toBeNull();
  });
});
