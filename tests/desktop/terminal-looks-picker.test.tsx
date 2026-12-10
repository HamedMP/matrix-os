// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { useDesktopAccountTerminalAppearance } from "../../desktop/src/renderer/src/features/terminal/desktop-account-appearance";
import { DesktopTerminalThemePicker } from "../../desktop/src/renderer/src/features/terminal/DesktopTerminalThemePicker";
import { useTerminalAppearance } from "../../desktop/src/renderer/src/stores/terminal-appearance";
import { AppError } from "../../desktop/src/shared/app-error";

afterEach(cleanup);

function Harness({ api }: { api: unknown }) {
  useDesktopAccountTerminalAppearance(api as never);
  return <DesktopTerminalThemePicker />;
}

const doc = { revision: 1, appearance: DEFAULT_TERMINAL_APPEARANCE, updatedAt: "2026-12-08T01:00:00.000Z" };

describe("Electron terminal looks picker", () => {
  it("flag on: the Terminal theme button opens the shared looks panel and terminals take the account look", async () => {
    const api = {
      get: vi.fn(async (path: string) => (path === "/api/terminal/themes" ? { themes: [] } : doc)),
      patch: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(),
    };
    render(<Harness api={api} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Terminal theme" })).toBeTruthy());
    await waitFor(() => expect(useTerminalAppearance.getState().account?.themeId).toMatch(/^matrix-(night|light)$/));
    expect(useTerminalAppearance.getState().account).toMatchObject({
      font: { family: "Geist Mono", size: 13, lineHeight: 1.35 }, cursor: { style: "bar", blink: true }, scrollback: 10_000, optionAsMeta: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Terminal theme" }));
    expect(await screen.findByRole("listbox", { name: "Themes" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Font, cursor and behavior" })).toBeTruthy();
  });

  it("flag off (503): the local shell theme picker stays and no account look applies", async () => {
    const api = {
      get: vi.fn(async () => { throw new AppError("unavailable" as never, { httpStatus: 503, detail: "unavailable" }); }),
      patch: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(),
    };
    render(<Harness api={api} />);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Shell theme" })).toBeTruthy();
    expect(useTerminalAppearance.getState().account).toBeNull();
  });
});
