// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AppearanceWallpaper, wallpaperTiles } from "../../packages/ui/src/settings/appearance/AppearanceWallpaper";

// Figma 3g.13 Wallpaper: 'Saved locally in system/wallpapers.', the bundled tiles first (Dawn, Dusk, Night…), the
// owner's own files after, then 'Your image' to upload. Faults: a tile that doesn't save; uploads hidden; the
// selected wallpaper not shown as selected.
afterEach(cleanup);

it("orders bundled tiles first with friendly names, then the owner's files", () => {
  const tiles = wallpaperTiles(["holiday.png", "matrix-night.webp", "matrix-dawn.webp", "matrix-dusk.webp"], (name) => `/w/${name}`);
  expect(tiles.map((tile) => tile.label)).toEqual(["Dawn", "Dusk", "Night", "holiday"]);
  expect(tiles[0]!.url).toBe("/w/matrix-dawn.webp");
});

it("selects a wallpaper and uploads an image", () => {
  const onSelect = vi.fn();
  const onUpload = vi.fn();
  const tiles = wallpaperTiles(["matrix-dawn.webp", "matrix-dusk.webp"], (name) => `/w/${name}`);
  render(<AppearanceWallpaper tiles={tiles} selected="matrix-dusk.webp" onSelect={onSelect} onUpload={onUpload} />);
  const section = screen.getByRole("region", { name: "Wallpaper" });
  expect(section.textContent).toContain("Saved locally in system/wallpapers.");
  expect(within(section).getByRole("button", { name: "Wallpaper: Dusk" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(within(section).getByRole("button", { name: "Wallpaper: Dawn" }));
  expect(onSelect).toHaveBeenCalledWith("matrix-dawn.webp");
  const file = new File(["x"], "me.png", { type: "image/png" });
  fireEvent.change(within(section).getByLabelText("Your image"), { target: { files: [file] } });
  expect(onUpload).toHaveBeenCalledWith(file);
});
