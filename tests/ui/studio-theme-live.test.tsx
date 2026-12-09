// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MatrixClientError } from "@matrix-os/client";
import { afterEach, expect, it, vi } from "vitest";
import { ThemeActiveSchema, ThemeListSchema, type ThemeActive } from "@matrix-os/contracts/theme-file";
import ElectronStudioThemes from "../../desktop/src/renderer/src/features/settings/sections/StudioThemesBlock";
import { StudioThemesBlock as WebStudioThemes } from "../../shell/src/components/settings/sections/StudioThemesBlock";

const io = vi.hoisted(() => ({
  active: vi.fn(),
  apply: vi.fn(),
  enabled: true,
  list: vi.fn(),
  subscribe: vi.fn((_operation: string, _events: { onLive(): void }) => ({ close: vi.fn() })),
  connection: { api: { forSession: vi.fn(() => ({})) }, authGeneration: 12, runtimeSlot: "primary" },
  appearance: { refreshServerTheme: vi.fn() },
}));

vi.mock("../../shell/src/lib/matrix-client", () => ({
  getShellMatrixClient: () => ({ themes: io, subscribe: io.subscribe, flags: { get: () => io.enabled } }),
  useStudioFlag: () => true,
}));
vi.mock("../../desktop/src/renderer/src/lib/matrix-client", () => ({
  matrixClientFor: () => ({ themes: io, subscribe: io.subscribe, flags: { get: () => io.enabled } }),
  useDesktopStudioFlag: () => io.enabled,
}));
vi.mock("../../desktop/src/renderer/src/stores/connection", () => ({
  useConnection: Object.assign((select: (state: typeof io.connection) => unknown) => select(io.connection), { getState: () => io.connection }),
}));
vi.mock("../../desktop/src/renderer/src/stores/appearance", () => ({
  useAppearance: (select: (state: typeof io.appearance) => unknown) => select(io.appearance),
}));

afterEach(() => {
  cleanup();
  io.enabled = true;
  vi.clearAllMocks();
});

it.each(["runtime", "flag"])("stops a conflict retry when the %s changes during recovery", async change => {
  const recovering = Promise.withResolvers<ThemeActive>();
  io.active.mockResolvedValueOnce(active("light", 1)).mockReturnValueOnce(recovering.promise);
  io.list.mockResolvedValue({ items: [], skipped: 0 });
  io.apply.mockRejectedValueOnce(new MatrixClientError("conflict")).mockResolvedValue(active("dark", 3));
  render(<ElectronStudioThemes />);
  const button = await screen.findByRole("radio", { name: "dark" });
  await act(async () => { fireEvent.click(button); });
  expect(io.active).toHaveBeenCalledTimes(2);
  expect(io.connection.api.forSession).toHaveBeenCalledWith({ authGeneration: 12, runtimeSlot: "primary" });
  if (change === "runtime") io.connection.api = { forSession: vi.fn(() => ({})) };
  else io.enabled = false;
  await act(async () => { recovering.resolve(active("light", 2)); });
  expect(io.apply).toHaveBeenCalledTimes(1);
  expect(io.appearance.refreshServerTheme).not.toHaveBeenCalled();
});

function active(mode: ThemeActive["mode"], revision: number): ThemeActive {
  return ThemeActiveSchema.parse({ themeId: "matrix", mode, revision, accent: null, fellBack: false });
}

it.each([["Web", WebStudioThemes], ["Electron", ElectronStudioThemes]] as const)(
  "keeps a newer %s event when an earlier theme write acknowledges late", async (_host, Block) => {
  const saved = Promise.withResolvers<ThemeActive>();
  io.active.mockResolvedValueOnce(active("light", 1)).mockResolvedValueOnce(active("system", 3));
  io.list.mockResolvedValue({ items: [], skipped: 0 });
  io.apply.mockReturnValueOnce(saved.promise);
  render(<Block />);
  const button = await screen.findByRole("radio", { name: "dark" });
  await act(async () => { fireEvent.click(button); });
  await act(async () => { io.subscribe.mock.calls[0]![1].onLive(); });
  await act(async () => { saved.resolve(active("dark", 2)); });
  expect(screen.getByRole("radio", { name: "system" }).getAttribute("aria-checked")).toBe("true");
});

it.each([["Web", WebStudioThemes], ["Electron", ElectronStudioThemes]] as const)(
  "admits only one %s write until the first request settles", async (_host, Block) => {
    const saved = Promise.withResolvers<ThemeActive>();
    io.active.mockResolvedValue(active("light", 1));
    io.list.mockResolvedValue({ items: [], skipped: 0 });
    io.apply.mockReturnValue(saved.promise);
    render(<Block />);
    const dark = await screen.findByRole("radio", { name: "dark" });
    fireEvent.click(dark);
    fireEvent.click(screen.getByRole("radio", { name: "system" }));
    expect(io.apply).toHaveBeenCalledTimes(1);
    expect(dark.closest("fieldset")?.disabled).toBe(true);
    await act(async () => { saved.resolve(active("dark", 2)); });
    expect(dark.closest("fieldset")?.disabled).toBe(false);
  },
);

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
