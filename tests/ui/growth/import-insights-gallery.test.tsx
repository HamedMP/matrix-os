// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebStudioGallery } from "@/components/studio/StudioGallery";
import { DesktopStudioGalleryGate } from "@desktop/renderer/src/features/studio/StudioGallery";

const flags = vi.hoisted(() => ({ growth: false }));
vi.mock("@/components/studio/use-shell-studio-flags", () => ({
  useShellStudioFlags: () => ({ shell: true }),
  useShellFlagLookup: () => (flag: string) => flag === "studio_v2_growth" && flags.growth,
}));
vi.mock("@desktop/renderer/src/features/studio/use-desktop-studio-flags", () => ({
  useDesktopStudioGate: () => true,
  desktopStudioMaterial: () => "flat",
  useDesktopFlagLookup: () => (flag: string) => flag === "studio_v2_growth" && flags.growth,
}));

afterEach(() => {
  cleanup();
  flags.growth = false;
  history.replaceState(null, "", "/");
});

describe.each([["Web", WebStudioGallery], ["Electron", DesktopStudioGalleryGate]] as const)(
  "%s Studio gallery",
  (_host, Gallery) => {
    it("mounts the private import review fixture only when growth is enabled", async () => {
      history.replaceState(null, "", "/#studio-gallery");
      const { rerender } = render(<Gallery />);
      expect(screen.queryByRole("heading", { name: /1,240 chats/ })).toBeNull();
      flags.growth = true;
      rerender(<Gallery />);
      expect(await screen.findByRole("heading", { name: /1,240 chats/ })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Add 4 and continue" })).toBeTruthy();
    });
  },
);
