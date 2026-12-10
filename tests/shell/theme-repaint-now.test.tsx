// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

// fid-polish (theming proof QA 9d3d279865): after a gallery apply, Web waited for the theme.json file-watcher round
// trip before anything changed, so Studio stayed on the old palette for seconds. The gallery binding now repaints at
// once: it re-reads the account theme and publishes it like a save. A failed read changes nothing.
// Faults: no repaint hook on Web; a failed read painting the default theme.
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "https://computer.example" }));
let captured: { repaint?: () => void } | null = null;
vi.mock("@matrix-os/ui/theme-gallery", () => ({
  AccountThemeGallery: ({ binding }: { binding: { repaint?: () => void } | null }) => { captured = binding; return null; },
}));
vi.mock("@/lib/matrix-client", () => ({ getShellMatrixClient: () => ({ themes: {}, flags: { get: () => true } }), useStudioFlag: () => true }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); captured = null; });

it("repaints from the account theme right after an apply", async () => {
  const seen: unknown[] = [];
  const listener = (event: Event) => seen.push((event as CustomEvent).detail);
  window.addEventListener("matrix-theme-saved", listener);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ appearance: { themeId: "forest", mode: "dark" } })));
  const { StudioThemesBlock } = await import("../../shell/src/components/settings/sections/StudioThemesBlock");
  render(<StudioThemesBlock />);
  expect(captured?.repaint).toBeTypeOf("function");
  captured!.repaint!();
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  expect(seen[0]).toMatchObject({ gatewayUrl: "https://computer.example" });
  window.removeEventListener("matrix-theme-saved", listener);
});

it("changes nothing when the re-read fails", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const seen: unknown[] = [];
  const listener = (event: Event) => seen.push(event);
  window.addEventListener("matrix-theme-saved", listener);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500 })));
  const { repaintThemeFromAccount } = await import("../../shell/src/hooks/useTheme");
  await repaintThemeFromAccount();
  expect(seen).toHaveLength(0);
  window.removeEventListener("matrix-theme-saved", listener);
});
