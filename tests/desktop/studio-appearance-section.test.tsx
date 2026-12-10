// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Tooltip from "@radix-ui/react-tooltip";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { useStudioShell } from "../../desktop/src/renderer/src/stores/studio/studio-shell";

// Electron adapter for the shared 3g.13 page (parity with Web, t14m): Skins switch the Electron view store,
// Wallpaper reads and saves desktop config on the session's computer, Zoom and Typography sit in More.
// Faults: Electron missing Skins/Wallpaper that Web has; a wallpaper save sent to the wrong computer.
vi.mock("../../desktop/src/renderer/src/features/settings/sections/StudioThemesBlock", () => ({
  default: ({ onOpenFolder }: { onOpenFolder?: () => void }) => <section aria-label="Mode"><h3>Mode</h3><button onClick={onOpenFolder}>Open folder</button></section>,
}));
const requestFilesLocation = vi.fn();
vi.mock("@matrix-os/ui/files-explorer", () => ({ requestFilesLocation: (...args: unknown[]) => requestFilesLocation(...args) }));
vi.mock("../../desktop/src/renderer/src/lib/matrix-client", () => ({ matrixClientFor: vi.fn(), useDesktopStudioFlag: () => false }));
vi.mock("../../desktop/src/renderer/src/features/terminal/desktop-account-appearance", () => ({ useDesktopTerminalLooks: () => null }));

const send = vi.fn(async (url: string, init?: RequestInit) => {
  const path = new URL(url).pathname;
  if (path === "/api/settings/wallpapers") return Response.json({ wallpapers: ["holiday.png"] });
  if (path === "/api/settings/desktop" && init?.method === "PATCH") return Response.json({ config: {} });
  if (path === "/api/settings/desktop") return Response.json({ background: { type: "wallpaper", name: "matrix-dusk.webp" } });
  if (path === "/api/files/blob") return new Response(new Blob(["x"], { type: "image/png" }));
  return new Response(null, { status: 404 });
});

beforeEach(() => {
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }));
  useConnection.setState({ api: createApiClient({ baseUrl: "https://computer.example", getRuntimeSlot: () => "primary", fetchFn: send }), status: "signed-in" });
});
afterEach(() => { cleanup(); useConnection.setState(useConnection.getInitialState(), true); vi.clearAllMocks(); });

it("wires the shared Appearance page to the Electron stores and session", async () => {
  const setView = vi.spyOn(useStudioShell.getState(), "setView");
  useStudioShell.setState({ setView });
  const { default: StudioAppearanceSection } = await import("../../desktop/src/renderer/src/features/settings/sections/StudioAppearanceSection");
  // App.tsx provides the tooltip context the Electron icon buttons need.
  render(<Tooltip.Provider><StudioAppearanceSection /></Tooltip.Provider>);
  const titles = screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
  expect(titles).toEqual(["Mode", "Skins", "Wallpaper", "Layout", "Material", "Motion", "Live preview"]);
  fireEvent.click(screen.getByRole("button", { name: "Use Win11" }));
  expect(setView).toHaveBeenCalledWith("view:matrix.win11");
  const wallpaper = screen.getByRole("region", { name: "Wallpaper" });
  await waitFor(() => expect(within(wallpaper).getByRole("button", { name: "Wallpaper: Dusk" }).getAttribute("aria-pressed")).toBe("true"));
  fireEvent.click(within(wallpaper).getByRole("button", { name: "Wallpaper: Dawn" }));
  await waitFor(() => expect(send.mock.calls.some(([url, init]) => new URL(url).pathname === "/api/settings/desktop" && init?.method === "PATCH"
    && String(init.body).includes("matrix-dawn.webp"))).toBe(true));
  // 3g.13 Open folder (WS-9): ~/system/themes on the session's computer, then the Files tab claims it.
  const { useTabs } = await import("../../desktop/src/renderer/src/stores/tabs");
  const openTab = vi.spyOn(useTabs.getState(), "openTab").mockImplementation(() => undefined as never);
  useTabs.setState({ openTab });
  fireEvent.click(screen.getByRole("button", { name: "Open folder" }));
  expect(requestFilesLocation).toHaveBeenCalledWith({ computerId: "computer:primary", path: "system/themes" });
  expect(openTab).toHaveBeenCalled();
  // Off the Mac (jsdom's platform), Rex material reads 'macOS app only'.
  expect(screen.getByText("macOS app only")).toBeTruthy();
  fireEvent.click(screen.getByText("More"));
  expect(screen.getByText("Zoom")).toBeTruthy();
});
