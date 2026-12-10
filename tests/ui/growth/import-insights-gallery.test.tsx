// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
      expect(screen.queryByRole("heading", { name: "Give $5, get $5" })).toBeNull();
      flags.growth = true;
      rerender(<Gallery />);
      expect(await screen.findByRole("heading", { name: /1,240 chats/ })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Add 4 and continue" })).toBeTruthy();
      const billing = within(screen.getByRole("region", { name: "81.13 Billing referral" }));
      expect(billing.getByRole("heading", { name: "Give $5, get $5" })).toBeTruthy();
      expect(screen.getByRole("region", { name: "81.14 Gmail in Chat" })).toBeTruthy();
      expect(screen.getByRole("region", { name: "81.15 Gmail inbox summary" })).toBeTruthy();
    });

    it("opens the onboarding import dialog from the gallery with three selectable providers", async () => {
      history.replaceState(null, "", "/#studio-gallery");
      flags.growth = true;
      HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      HTMLDialogElement.prototype.close = function () { this.open = false; };
      render(<Gallery />);
      fireEvent.click(await screen.findByRole("button", { name: "Preview chat import" }));
      const dialog = within(await screen.findByRole("dialog", { name: "Bring your chat history" }));
      expect(dialog.getByRole("radio", { name: "ChatGPT", checked: true })).toBeTruthy();
      expect(dialog.getByRole<HTMLProgressElement>("progressbar", { name: "Sample archive progress" }).value).toBe(62);
      expect(dialog.getByRole("radio", { name: "Claude" })).toBeTruthy();
      fireEvent.click(dialog.getByRole("radio", { name: "Gemini" }));
      expect(dialog.getByRole("radio", { name: "Gemini", checked: true })).toBeTruthy();
      expect(dialog.getByText("Google Takeout › Gemini apps")).toBeTruthy();
      expect(dialog.getByText("gemini-takeout.zip")).toBeTruthy();
      fireEvent.click(dialog.getByRole("button", { name: "Skip for now" }));
      expect(screen.queryByRole("dialog", { name: "Bring your chat history" })).toBeNull();
    });
  },
);
