// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { settingsPages } from "@matrix-os/ui/settings";
import { ensureDesktopSettingsPages } from "../../desktop/src/renderer/src/features/settings/studio-settings-pages";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";

// Hamed 2026-12-13: terminal themes could not be set in desktop Settings. Figma 19.1 puts Terminal in the
// Workspace group with its theme gallery; Electron registers the shared page behind the terminals flag.
afterEach(() => { cleanup(); useConnection.setState(useConnection.getInitialState(), true); });

describe("Settings › Terminal on Electron", () => {
  it("is listed in Workspace behind the terminals flag and found by theme searches", () => {
    ensureDesktopSettingsPages();
    const page = settingsPages.get("terminal");
    expect(page).toMatchObject({ group: "workspace", label: "Terminal", flag: "studio_v2_terminals" });
    expect(page?.keywords).toEqual(expect.arrayContaining(["theme", "font", "cursor"]));
  });

  it("loads a page that asks to sign in before reading the account look", async () => {
    ensureDesktopSettingsPages();
    const Page = await settingsPages.get("terminal")!.load();
    render(<Page context={{}} />);
    expect(screen.getByRole("status")).toHaveTextContent("Sign in to change terminal settings.");
  });
});
