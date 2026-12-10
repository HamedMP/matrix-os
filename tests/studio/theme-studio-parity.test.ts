// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { getThemeVariant } from "../../packages/brand/src/themes/index.js";
import { deriveThemeVariant } from "../../packages/brand/src/themes/derive.js";
import { updateWebTheme } from "../../packages/brand/src/themes/web-theme";
import { studioPaletteVars } from "../../packages/brand/src/themes/studio-palette.js";
import { DEFAULT_THEME, saveTheme } from "../../shell/src/hooks/useTheme";
import { paintActiveTheme } from "../../desktop/src/renderer/src/stores/appearance-server-theme";
import { applyUnifiedTheme } from "../../desktop/src/renderer/src/design/themes/apply";
import { readAppViewerTheme } from "../../shell/src/components/desktop/app-viewer-studio-theme";

vi.mock("../../shell/src/hooks/useFileWatcher", () => ({ useFileWatcher: vi.fn() }));
vi.mock("../../shell/src/lib/gateway", () => ({ getGatewayUrl: () => "http://localhost:4000" }));

// Hamed: the theme chosen in Settings → Appearance applies to Studio, Desktop and Canvas on Web and
// Electron. Faults caught: a painter that leaves Studio on fixed Figma colours under a palette or
// accent, a palette left behind after returning to Matrix, and Web not marking the palette like Electron.
type Painter = (themeId: string, mode: "light" | "dark", accent?: string) => Promise<void>;
const painters: Array<[string, Painter]> = [
  ["Web useTheme", async (themeId, mode, accent) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
    await saveTheme(updateWebTheme(DEFAULT_THEME, { themeId, mode, accent: accent ?? null }));
  }],
  ["Electron server theme", async (themeId, mode, accent) => {
    paintActiveTheme({ themeId, mode, accent: accent ?? null, revision: 1, fellBack: false, dataTheme: null } as never);
  }],
  ["Electron local theme", async (themeId, mode, accent) => {
    applyUnifiedTheme(themeId, mode);
    if (accent) throw new Error("the local painter has no accent input");
  }],
];

const root = () => document.documentElement;
const studioProperties = () => Array.from({ length: root().style.length }, (_, index) => root().style.item(index)).filter((name) => name.startsWith("--studio-"));

afterEach(() => {
  root().removeAttribute("style");
  root().removeAttribute("data-theme-id");
  vi.unstubAllGlobals();
});

describe.each(painters)("%s", (_, paint) => {
  it("paints the chosen palette onto Studio and marks it on the root", async () => {
    await paint("forest", "dark");
    const expected = studioPaletteVars(getThemeVariant("forest", "dark").chrome, "dark");
    expect(root().getAttribute("data-theme-id")).toBe("forest");
    for (const [name, value] of Object.entries(expected)) expect(root().style.getPropertyValue(name)).toBe(value);
  });

  it("returns Studio to Figma when the owner picks Matrix again", async () => {
    await paint("sunset", "light");
    await paint("matrix", "light");
    expect(root().getAttribute("data-theme-id")).toBe("matrix");
    expect(studioProperties()).toEqual([]);
  });
});

it("carries the chosen interface font into Studio on Web", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
  await saveTheme(updateWebTheme(DEFAULT_THEME, { fontId: "inter" }));
  expect(root().style.getPropertyValue("--studio-font-sans")).toMatch(/^Inter,/);
  await saveTheme(updateWebTheme(DEFAULT_THEME, { fontId: "geist" }));
  expect(root().style.getPropertyValue("--studio-font-sans")).toBe("");
});

it("hands the chosen palette to apps hosted inside Studio on Web", async () => {
  await painters[0]![1]("forest", "dark");
  root().setAttribute("data-studio-active", "");
  try {
    const chrome = getThemeVariant("forest", "dark").chrome;
    const { vars } = readAppViewerTheme(root());
    expect(vars["--matrix-bg"]).toBe(chrome.background);
    expect(vars["--matrix-fg"]).toBe(chrome.foreground);
    expect(vars["--matrix-primary"]).toBe(chrome.primary);
  } finally {
    root().removeAttribute("data-studio-active");
  }
});

it.each(painters.slice(0, 2))("%s moves the Studio primary action to a custom accent", async (_, paint) => {
  await paint("matrix", "light", "#db2777");
  const chrome = deriveThemeVariant(getThemeVariant("matrix", "light"), { accent: "#db2777" }).chrome;
  expect(root().style.getPropertyValue("--studio-action-primary")).toBe("#db2777");
  expect(root().style.getPropertyValue("--studio-action-primary-fg")).toBe(chrome.primaryForeground);
  expect(root().style.getPropertyValue("--studio-surface-base")).toBe("");
});
