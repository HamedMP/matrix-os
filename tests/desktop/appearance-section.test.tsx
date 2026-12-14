// @vitest-environment jsdom

import * as Tooltip from "@radix-ui/react-tooltip";
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppearanceSection from "../../desktop/src/renderer/src/features/settings/sections/AppearanceSection";
import { DEFAULT_THEME_ID, unifiedThemes } from "../../desktop/src/renderer/src/design/themes";
import { useAppearance } from "../../desktop/src/renderer/src/stores/appearance";
import { desktopShortcutLabel } from "../../desktop/src/renderer/src/lib/platform-labels";
import { useDesktopStudioFlag } from "../../desktop/src/renderer/src/lib/matrix-client";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";

vi.mock("../../desktop/src/renderer/src/lib/matrix-client", () => ({
  useDesktopStudioFlag: vi.fn(() => false),
  matrixClientFor: () => ({
    themes: {
      list: async () => ({ items: [], skipped: 0 }),
      active: async () => ({ themeId: "matrix", mode: "light", revision: 1, accent: null, fellBack: false }),
    },
    subscribe: () => ({ close: vi.fn() }),
  }),
}));

/** The swatch `steps` after `id` in display order; the order itself is the theme list's, not this test's. */
function after(id: string, steps: number) {
  const index = unifiedThemes.findIndex((theme) => theme.id === id);
  return unifiedThemes[(index + steps) % unifiedThemes.length]!;
}

const ZOOM_IN_LABEL = `Zoom in (${desktopShortcutLabel("=")})`;
const ZOOM_OUT_LABEL = `Zoom out (${desktopShortcutLabel("-")})`;

// IconButton uses Radix tooltips; App.tsx provides the Tooltip.Provider in
// production, so tests wrap the section the same way.
function renderSection() {
  return render(
    <Tooltip.Provider>
      <AppearanceSection />
    </Tooltip.Provider>,
  );
}

describe("AppearanceSection", () => {
  const invoke = vi.fn();

  beforeEach(() => {
    vi.mocked(useDesktopStudioFlag).mockReturnValue(false);
    useConnection.setState({ api: null });
    invoke.mockClear();
    useAppearance.setState({ mode: "light", themeId: DEFAULT_THEME_ID, zoom: 1, hydrated: true, pending: false, error: null, fontId: "geist", monoFontId: "jetbrains", customTheme: null });
    vi.stubGlobal("operator", {
      invoke,
      on: vi.fn(),
    });
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
    invoke.mockImplementation(() => Promise.resolve({ ok: true }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    const root = document.documentElement;
    root.removeAttribute("data-theme");
    root.removeAttribute("data-theme-id");
    root.removeAttribute("style");
  });

  it("lists every unified theme as a selectable swatch", async () => {
    renderSection();

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(unifiedThemes.length);
    expect(screen.getByRole("radio", { name: "Use Matrix theme" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Use Operator theme" })).not.toBeNull();
    expect(screen.getByRole("radio", { name: "Use Matrix Neon theme" })).not.toBeNull();
  });

  it("shows a single set of theme and mode choices when the Studio gallery is ready", async () => {
    useConnection.setState({ api: createApiClient({ baseUrl: "https://test.invalid", getRuntimeSlot: () => "default" }) });
    vi.mocked(useDesktopStudioFlag).mockReturnValue(true);
    renderSection();
    expect(await screen.findByRole("radio", { name: "dark", checked: false })).toHaveProperty("disabled", false);
    expect(screen.queryByRole("region", { name: "Color mode" })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Theme" })).toBeNull();
    expect(screen.getByLabelText("Interface font")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create custom theme" })).toBeNull();
    expect(screen.getByRole("button", { name: ZOOM_IN_LABEL })).toBeTruthy();
  });

  it("can change local mode when the gallery flag is cached and the computer is offline", async () => {
    vi.mocked(useDesktopStudioFlag).mockReturnValue(true);
    renderSection();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Dark" })); });
    expect(useAppearance.getState().mode).toBe("dark");
    expect(screen.queryByRole("radiogroup", { name: "Mode" })).toBeNull();
  });

  it("selects the neon Matrix theme for the whole Desktop app", async () => {
    renderSection();

    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "Use Matrix Neon theme" })); });

    expect(useAppearance.getState().themeId).toBe("matrix-neon");
    expect(document.documentElement.getAttribute("data-theme-id")).toBe("matrix-neon");
  });

  it("selects a theme, applies it, and persists it", async () => {
    renderSection();

    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "Use Dracula theme" })); });

    expect(useAppearance.getState().themeId).toBe("dracula");
    expect(document.documentElement.getAttribute("data-theme-id")).toBe("dracula");
    expect(invoke).toHaveBeenCalledWith("state:set", {
      key: "appearance",
      value: { fontId: "geist", monoFontId: "jetbrains", customTheme: null, theme: "light", themeId: "dracula", translucentSidebar: true, zoom: 1 },
    });
  });

  it("moves between theme swatches with arrow keys", async () => {
    renderSection();

    const selected = screen.getByRole("radio", { name: "Use Matrix theme" });
    expect(selected.getAttribute("tabindex")).toBe("0");
    expect(screen.getByRole("radio", { name: `Use ${after("matrix", 1).name} theme` }).getAttribute("tabindex")).toBe("-1");

    // ArrowRight selects and focuses the next swatch (WAI-ARIA radio group).
    await act(async () => { fireEvent.keyDown(selected, { key: "ArrowRight" }); });
    expect(useAppearance.getState().themeId).toBe(after("matrix", 1).id);
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: `Use ${after("matrix", 1).name} theme` }));

    // ArrowLeft wraps backwards from the first entry.
    await act(async () => { fireEvent.keyDown(screen.getByRole("radio", { name: `Use ${after("matrix", 1).name} theme` }), { key: "ArrowLeft" }); });
    expect(useAppearance.getState().themeId).toBe("matrix");
    await act(async () => { fireEvent.keyDown(screen.getByRole("radio", { name: "Use Matrix theme" }), { key: "ArrowUp" }); });
    expect(useAppearance.getState().themeId).toBe(unifiedThemes.at(-1)?.id);
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: `Use ${unifiedThemes.at(-1)?.name} theme` }));
  });

  it("keeps keyboard focus through a pending save and blocks extra selections", async () => {
    let finishSave!: (value: { ok: boolean }) => void;
    invoke.mockImplementation(() => new Promise(resolve => { finishSave = resolve; }));
    renderSection();
    const matrix = screen.getByRole("radio", { name: "Use Matrix theme" });
    matrix.focus();
    await act(async () => { fireEvent.keyDown(matrix, { key: "ArrowRight" }); });

    const operator = screen.getByRole("radio", { name: `Use ${after("matrix", 1).name} theme` });
    expect(useAppearance.getState().pending).toBe(true);
    expect(operator).toHaveProperty("disabled", false);
    expect(operator.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(operator);
    fireEvent.keyDown(operator, { key: "ArrowRight" });
    fireEvent.click(screen.getByRole("radio", { name: `Use ${after("matrix", 3).name} theme` }));
    expect(document.activeElement).toBe(operator);
    expect(invoke).toHaveBeenCalledTimes(1);

    await act(async () => { finishSave({ ok: true }); });
    expect(document.activeElement).toBe(operator);
    expect(operator.getAttribute("aria-disabled")).toBe("false");
    await act(async () => { fireEvent.keyDown(operator, { key: "ArrowRight" }); });
    await act(async () => { finishSave({ ok: true }); });
    expect(useAppearance.getState().themeId).toBe(after("matrix", 2).id);
  });

  it("switches the mode through the store", async () => {
    renderSection();

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Dark" })); });

    expect(useAppearance.getState().mode).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("publishes the painted light and dark scheme to appearance consumers", async () => {
    useAppearance.setState({ resolvedMode: "light", serverTheme: null });
    renderSection();
    const root = document.documentElement;
    const observed: string[][] = [];
    const unsubscribe = useAppearance.subscribe((state, previous) => {
      if (state.resolvedMode !== previous.resolvedMode) {
        observed.push([state.resolvedMode, root.dataset.theme ?? "", root.style.colorScheme]);
      }
    });
    try {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Dark" })); });
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Light" })); });
      expect(observed).toEqual([["dark", "dark", "dark"], ["light", "light", "light"]]);
    } finally {
      unsubscribe();
    }
  });

  it("publishes a new hosted-app palette when the theme changes within Light", async () => {
    renderSection();
    const root = document.documentElement;
    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "Use Dracula theme" })); });
    const old = useAppearance.getState().appliedTheme;
    expect(old).toMatchObject({ mode: "light", variables: { "--matrix-color-scheme": "light", "--matrix-accent": root.style.getPropertyValue("--accent") } });

    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "Use Nord theme" })); });
    const next = useAppearance.getState().appliedTheme;
    expect(next?.mode).toBe("light");
    expect(next?.variables["--matrix-accent"]).toBe(root.style.getPropertyValue("--accent"));
    expect(next?.variables["--matrix-bg"]).toBe(root.style.getPropertyValue("--bg-app"));
    expect(next?.variables["--matrix-accent"]).not.toBe(old?.variables["--matrix-accent"]);
  });

  it("paints the shared Settings cards and labels in the selected appearance", async () => {
    renderSection();
    const palette = document.documentElement.style;
    const readSettingsTokens = () => ["--card", "--border", "--muted-foreground"].map(name => palette.getPropertyValue(name));
    const readDesktopTokens = () => ["--bg-surface", "--border-default", "--text-secondary"].map(name => palette.getPropertyValue(name));

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Dark" })); });
    const dark = readSettingsTokens();
    expect(dark).toEqual(readDesktopTokens());

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Light" })); });
    expect(readSettingsTokens()).toEqual(readDesktopTokens());
    expect(readSettingsTokens()).not.toEqual(dark);
  });

  it("saves independent custom light and dark colors with the selected font", async () => {
    renderSection();
    await act(async () => { fireEvent.change(screen.getByLabelText("Interface font"), { target: { value: "inter" } }); });
    fireEvent.click(screen.getByRole("button", { name: "Create custom theme" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit light" }));
    fireEvent.change(screen.getByLabelText("Buttons color"), { target: { value: "#475926" } });
    fireEvent.click(screen.getByRole("button", { name: "Edit dark" }));
    fireEvent.change(screen.getByLabelText("Buttons color"), { target: { value: "#bed77b" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save custom theme" })); });
    expect(useAppearance.getState().customTheme).toEqual({ baseThemeId: "matrix", light: { accent: "#475926" }, dark: { accent: "#bed77b" } });
    expect(useAppearance.getState().fontId).toBe("inter");
    expect(useAppearance.getState().themeId).toBe("custom");
  });

  it("renders the Zoom row at 100% with Reset disabled", async () => {
    renderSection();

    expect(screen.getByText("Zoom")).not.toBeNull();
    expect(screen.getByText("100%")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Reset" })).toHaveProperty("disabled", true);
  });

  it("steps zoom through the store and applies it via IPC", async () => {
    renderSection();

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: ZOOM_IN_LABEL })); });

    expect(useAppearance.getState().zoom).toBe(1.1);
    expect(screen.getByText("110%")).not.toBeNull();
    expect(invoke).toHaveBeenCalledWith("app:set-zoom", { factor: 1.1 });
    expect(screen.getByRole("button", { name: "Reset" })).toHaveProperty("disabled", false);

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: ZOOM_OUT_LABEL })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: ZOOM_OUT_LABEL })); });

    expect(useAppearance.getState().zoom).toBe(0.9);
    expect(screen.getByText("90%")).not.toBeNull();
  });

  it("resets zoom to 100% from the Reset button", async () => {
    useAppearance.getState().setZoom(1.3);
    renderSection();

    const reset = screen.getByRole("button", { name: "Reset" });
    expect(reset).toHaveProperty("disabled", false);

    await act(async () => { fireEvent.click(reset); });

    expect(useAppearance.getState().zoom).toBe(1);
    expect(invoke).toHaveBeenCalledWith("app:set-zoom", { factor: 1 });
  });

  it("disables the steppers at the zoom bounds", async () => {
    useAppearance.getState().setZoom(2);
    renderSection();

    expect(screen.getByRole("button", { name: ZOOM_IN_LABEL })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: ZOOM_OUT_LABEL })).toHaveProperty("disabled", false);
  });
});
