// @vitest-environment jsdom

import React from "react";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { useStudioFlag } from "@/lib/matrix-client";
const catalog = vi.hoisted(() => vi.fn(async () => ({ items: [], skipped: 0 })));

vi.mock("@/lib/matrix-client", () => ({
  useStudioFlag: vi.fn(() => false),
  getShellMatrixClient: () => ({
    themes: { list: catalog, active: async () => ({ themeId: "matrix", mode: "light", revision: 1, accent: null, fellBack: false }) },
    subscribe: () => ({ close: vi.fn() }),
  }),
}));

const shared = vi.hoisted(() => ({
  saveDesktopConfigMock: vi.fn(),
  saveDesktopConfigPatchMock: vi.fn(),
  setDockMock: vi.fn(),
  storeDock: { position: "left", size: 56, iconSize: 40, autoHide: false },
  config: {
    background: { type: "wallpaper", name: "forest.png" } as const,
    dock: { position: "left", size: 56, iconSize: 40, autoHide: false } as const,
    pinnedApps: [],
  },
}));

vi.mock("@/hooks/useTheme", () => ({
  useTheme: () => ({ mode: "dark" }),
  useThemeState: () => ({
    theme: { name: "matrix", mode: "dark", colors: { background: "#0d0c0c" }, fonts: {}, radius: "0.5rem" },
    loaded: true,
    loadError: null,
  }),
  saveTheme: vi.fn(),
}));

vi.mock("@/hooks/useDesktopConfig", () => ({
  useDesktopConfig: () => shared.config,
  saveDesktopConfig: shared.saveDesktopConfigMock,
  saveDesktopConfigPatch: shared.saveDesktopConfigPatchMock,
  buildMeshGradient: () => "linear-gradient(#111111, #222222)",
  BUNDLED_WALLPAPERS: new Set(["moraine-lake.jpg", "xp-bliss.jpg", "win11-bloom.jpg", "macos-light.svg"]),
  wallpaperUrl: (name: string, gatewayUrl: string) =>
    `${gatewayUrl}/api/files/blob?path=${encodeURIComponent(`system/wallpapers/${name}`)}`,
}));

vi.mock("@/stores/desktop-config", () => ({
  useDesktopConfigStore: Object.assign(
    (selector: (store: { dock: typeof shared.storeDock; setDock: typeof shared.setDockMock }) => unknown) => (
      selector({ dock: shared.storeDock, setDock: shared.setDockMock })
    ),
    { getState: () => ({ dock: shared.storeDock, setDock: shared.setDockMock }) },
  ),
}));

vi.mock("@/lib/gateway", () => ({
  getGatewayUrl: () => "http://gateway.test",
}));

vi.mock("@/components/ui/switch", () => ({
  Switch: () => null,
}));

import { AppearanceSection } from "../../shell/src/components/settings/sections/AppearanceSection.js";

class FileReaderMock {
  result: string | ArrayBuffer | null = "data:image/png;base64,ZmFrZQ==";
  onload: ((this: FileReader, ev: ProgressEvent<FileReader>) => unknown) | null = null;

  readAsDataURL(_file: Blob) {
    this.onload?.call(this as unknown as FileReader, {} as ProgressEvent<FileReader>);
  }
}

describe("AppearanceSection warning logs", () => {
  beforeEach(() => {
    vi.mocked(useStudioFlag).mockReturnValue(false);
    shared.saveDesktopConfigMock.mockReset();
    shared.saveDesktopConfigPatchMock.mockReset();
    shared.saveDesktopConfigPatchMock.mockResolvedValue(undefined);
    shared.setDockMock.mockReset();
    shared.storeDock = { position: "left", size: 56, iconSize: 40, autoHide: false };
    shared.setDockMock.mockImplementation((dock) => {
      shared.storeDock = dock;
    });
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({
      ok: true,
      json: async () => ({ wallpapers: ["forest.png"] }),
    })));
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    vi.stubGlobal("FileReader", FileReaderMock as unknown as typeof FileReader);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs fetch failures when loading wallpapers", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("network down"))));

    render(<AppearanceSection />);

    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith(
        "[appearance] Failed to fetch wallpapers:",
        expect.any(Error),
      );
    });
  });

  it("shows one gallery while keeping typography and desktop settings available", async () => {
    vi.mocked(useStudioFlag).mockReturnValue(true);
    const { getByRole, queryByRole, getByLabelText, getByAltText } = render(<AppearanceSection />);
    await waitFor(() => expect(getByAltText("forest.png")).toBeTruthy());
    expect(getByRole("radiogroup", { name: "Mode" })).toBeTruthy();
    expect(queryByRole("region", { name: "Color mode" })).toBeNull();
    expect(queryByRole("radiogroup", { name: "Theme" })).toBeNull();
    expect(getByLabelText("Interface font")).toBeTruthy();
    expect(getByRole("button", { name: "Edit custom theme" })).toBeTruthy();
    expect(getByRole("heading", { name: "Dock" })).toBeTruthy();
  });

  it("keeps the existing pickers usable when the theme catalog fails to load", async () => {
    vi.mocked(useStudioFlag).mockReturnValue(true);
    catalog.mockRejectedValueOnce(new Error("unavailable"));
    const { getByRole, queryByRole, findByAltText } = render(<AppearanceSection />);
    await findByAltText("forest.png");
    expect(queryByRole("radiogroup", { name: "Mode" })).toBeNull();
    expect(getByRole("button", { name: "Dark" })).toHaveProperty("disabled", false);
    expect(getByRole("radiogroup", { name: "Theme" })).toBeTruthy();
  });

  it("renders the design picker instead of the old global theme presets", async () => {
    const { queryByRole, getByRole, getByAltText } = render(<AppearanceSection />);

    await waitFor(() => {
      expect(getByAltText("forest.png")).toBeTruthy();
    });

    expect(getByRole("heading", { name: "Appearance" })).toBeTruthy();
    expect(getByRole("heading", { name: "Design" })).toBeTruthy();
    expect(getByRole("heading", { name: "Background" })).toBeTruthy();
    expect(getByRole("heading", { name: "Dock" })).toBeTruthy();
    expect(queryByRole("heading", { name: "Theme" })).toBeNull();
    expect(queryByRole("button", { name: /Sage/i })).toBeNull();
  });

  it("persists background and Dock controls as targeted patches", async () => {
    const { getByRole } = render(<AppearanceSection />);

    await waitFor(() => expect(getByRole("button", { name: "forest.png" })).toBeTruthy());
    fireEvent.click(getByRole("button", { name: "forest.png" }));
    fireEvent.click(getByRole("button", { name: "bottom" }));

    await waitFor(() => expect(shared.saveDesktopConfigPatchMock).toHaveBeenCalledTimes(2));
    expect(shared.saveDesktopConfigPatchMock).toHaveBeenNthCalledWith(1, {
      background: { type: "wallpaper", name: "forest.png" },
    });
    expect(shared.saveDesktopConfigPatchMock).toHaveBeenNthCalledWith(2, {
      dock: { position: "bottom" },
    });
    expect(shared.saveDesktopConfigMock).not.toHaveBeenCalled();
  });

  it("patches only the edited Dock field after a design changes the live Dock", async () => {
    const { getByRole } = render(<AppearanceSection />);

    await waitFor(() => expect(getByRole("slider", { name: "Dock size" })).toBeTruthy());
    shared.storeDock = { position: "bottom", size: 56, iconSize: 40, autoHide: false };
    fireEvent.change(getByRole("slider", { name: "Dock size" }), { target: { value: "60" } });

    await waitFor(() => expect(shared.saveDesktopConfigPatchMock).toHaveBeenCalledWith({
      dock: { size: 60 },
    }));
    expect(shared.setDockMock).toHaveBeenCalledWith({
      position: "bottom",
      size: 60,
      iconSize: 40,
      autoHide: false,
    });
  });

  it("logs upload failures when the wallpaper POST fails", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ wallpapers: ["forest.png"] }),
      })
      .mockRejectedValueOnce(new Error("upload failed"));
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<AppearanceSection />);
    const input = container.querySelector('input[type="file"]');
    expect(input).not.toBeNull();

    fireEvent.change(input!, {
      target: {
        files: [new File(["binary"], "forest.png", { type: "image/png" })],
      },
    });

    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith(
        "[appearance] Failed to upload wallpaper:",
        expect.any(Error),
      );
    });
  });

  it("logs delete failures when the wallpaper DELETE fails", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ wallpapers: ["forest.png"] }),
      })
      .mockRejectedValueOnce(new Error("delete failed"));
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<AppearanceSection />);

    await waitFor(() => {
      expect(container.querySelector("button.absolute")).not.toBeNull();
    });

    fireEvent.click(container.querySelector("button.absolute")!);

    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith(
        '[appearance] Failed to delete wallpaper "forest.png":',
        expect.any(Error),
      );
    });
  });
});
