// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ThemeActiveSchema, ThemeListSchema, type ThemeActive } from "@matrix-os/contracts/theme-file";
import ElectronStudioThemes from "../../desktop/src/renderer/src/features/settings/sections/StudioThemesBlock";
import { StudioThemesBlock as WebStudioThemes } from "../../shell/src/components/settings/sections/StudioThemesBlock";

const io = vi.hoisted(() => ({
  active: vi.fn(),
  list: vi.fn(),
  subscribe: vi.fn((_operation: string, _events: { onLive(): void }) => ({ close: vi.fn() })),
  connection: { api: {} },
  appearance: { setThemeId: vi.fn(), setMode: vi.fn() },
}));

vi.mock("../../shell/src/lib/matrix-client", () => ({
  getShellMatrixClient: () => ({ themes: io, subscribe: io.subscribe }),
  useStudioFlag: () => true,
}));
vi.mock("../../desktop/src/renderer/src/lib/matrix-client", () => ({
  matrixClientFor: () => ({ themes: io, subscribe: io.subscribe }),
  useDesktopStudioFlag: () => true,
}));
vi.mock("../../desktop/src/renderer/src/stores/connection", () => ({
  useConnection: (select: (state: typeof io.connection) => unknown) => select(io.connection),
}));
vi.mock("../../desktop/src/renderer/src/stores/appearance", () => ({
  useAppearance: (select: (state: typeof io.appearance) => unknown) => select(io.appearance),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function active(mode: ThemeActive["mode"], revision: number): ThemeActive {
  return ThemeActiveSchema.parse({ themeId: "matrix", mode, revision, accent: null, fellBack: false });
}

it.each([
  ["Web", WebStudioThemes],
  ["Electron Desktop", ElectronStudioThemes],
] as const)("keeps the first live theme when the older %s snapshot finishes late", async (_surface, Block) => {
  const initial = Promise.withResolvers<ThemeActive>();
  io.active.mockReturnValueOnce(initial.promise).mockResolvedValueOnce(active("dark", 2));
  io.list.mockResolvedValue(ThemeListSchema.parse({ items: [], skipped: 0 }));
  render(<Block />);

  await act(async () => { io.subscribe.mock.calls[0]![1].onLive(); });
  expect(screen.getByRole("radio", { name: "dark" }).getAttribute("aria-checked")).toBe("true");

  await act(async () => { initial.resolve(active("light", 1)); });
  expect(screen.getByRole("radio", { name: "dark" }).getAttribute("aria-checked")).toBe("true");
});
