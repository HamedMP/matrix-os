// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Web adapter for the shared 3g.13 page (t14m): Skins switch the Web view store, Default view is the remembered
// presentation, Wallpaper saves desktop.json, Material reads 'macOS app only' on Web, Typography + Dock sit in More.
// Faults: a Web section with nothing behind it; switching view through a path other than the shell store.
const setView = vi.fn();
const savePatch = vi.fn(async () => undefined);
vi.mock("@/stores/studio/studio-shell", () => ({
  useWebStudioView: (select: (state: unknown) => unknown) => select({ active: true }),
  useWebStudioShell: (select: (state: unknown) => unknown) => select({ lastNonStudioView: "desktop", setView }),
}));
vi.mock("@/components/studio/use-shell-studio-flags", () => ({ useShellFlagLookup: () => () => false }));
vi.mock("@/hooks/use-appearance-mode", () => ({
  useAppearanceMode: () => ({ loaded: true, value: { themeId: "matrix", mode: "light", fontId: "geist", monoFontId: "geist-mono", customTheme: null },
    resolvedMode: "light", busy: false, error: null, change: vi.fn() }),
}));
vi.mock("@/hooks/useDesktopConfig", () => ({
  useDesktopConfig: () => ({ background: { type: "wallpaper", name: "matrix-dusk.webp" } }),
  saveDesktopConfigPatch: (...args: unknown[]) => savePatch(...(args as [])),
  BUNDLED_WALLPAPERS: new Set(["matrix-dawn.webp", "matrix-dusk.webp"]),
  wallpaperUrl: (name: string) => `/w/${name}`,
}));
vi.mock("@/components/terminal/TerminalAccountAppearance", () => ({ useShellTerminalLooks: () => ({ state: { status: "unavailable" } }) }));
vi.mock("../../shell/src/components/settings/sections/StudioThemesBlock", () => ({
  StudioThemesBlock: ({ onOpenFolder }: { onOpenFolder?: () => void }) => <section aria-label="Mode"><h3>Mode</h3><button onClick={onOpenFolder}>Open folder</button></section>,
}));
const requestFilesLocation = vi.fn();
vi.mock("@matrix-os/ui/files-explorer", () => ({ requestFilesLocation: (...args: unknown[]) => requestFilesLocation(...args) }));
vi.mock("../../shell/src/components/settings/sections/AppearanceSection", () => ({ AppearanceSection: () => <h4>Dock</h4> }));
vi.mock("../../shell/src/components/settings/ThemeSettings", () => ({ ThemeSettings: () => <h4>Typography</h4> }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "https://computer.example" }));

beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => Response.json({ wallpapers: ["holiday.png"] }))));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("wires the shared Appearance page to the Web stores", async () => {
  const { StudioAppearanceSection } = await import("../../shell/src/components/settings/sections/StudioAppearanceSection");
  render(<StudioAppearanceSection />);
  const titles = screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
  expect(titles).toEqual(["Mode", "Skins", "Wallpaper", "Layout", "Material", "Motion", "Live preview"]);
  expect(screen.getByText("Studio view · Matrix theme")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use XP Classic" }));
  expect(setView).toHaveBeenCalledWith("view:matrix.xp-classic");
  const wallpaper = screen.getByRole("region", { name: "Wallpaper" });
  await waitFor(() => expect(within(wallpaper).getByRole("button", { name: "Wallpaper: holiday" })).toBeTruthy());
  expect(within(wallpaper).getByRole("button", { name: "Wallpaper: Dusk" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(within(wallpaper).getByRole("button", { name: "Wallpaper: Dawn" }));
  await waitFor(() => expect(savePatch).toHaveBeenCalledWith({ background: { type: "wallpaper", name: "matrix-dawn.webp" } }));
  expect(screen.getByText("macOS app only")).toBeTruthy();
  // 3g.13 Open folder (WS-9 requestFilesLocation): ~/system/themes on this computer, then Files opens to claim it.
  const { studioHost } = await import("@matrix-os/ui/studio");
  const openTab = vi.spyOn(studioHost.host, "openTab").mockImplementation(() => undefined);
  fireEvent.click(screen.getByRole("button", { name: "Open folder" }));
  expect(requestFilesLocation).toHaveBeenCalledWith({ computerId: "computer:primary", path: "system/themes" });
  expect(openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "computer:primary", path: "__file-browser__" }, { title: "Files" });
  fireEvent.click(screen.getByText("More"));
  expect(screen.getByRole("heading", { name: "Typography" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Dock" })).toBeTruthy();
});
