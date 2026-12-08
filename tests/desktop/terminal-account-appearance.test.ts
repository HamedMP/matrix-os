import { describe, expect, it, vi } from "vitest";
import { desktopAppearanceRequest } from "../../desktop/src/renderer/src/features/terminal/desktop-account-appearance";
import { getDesktopTerminalXtermTheme } from "../../desktop/src/renderer/src/features/terminal/terminal-appearance";
import { AppError } from "../../desktop/src/shared/app-error";
import { BUILTIN_TERMINAL_THEMES, xtermTheme } from "@matrix-os/terminal-themes";

describe("Electron account terminal look", () => {
  it("adapts the desktop ApiClient to the shared appearance transport, keeping status codes", async () => {
    const api = {
      get: vi.fn(async () => ({ revision: 1 })),
      patch: vi.fn(async () => { throw new AppError("conflict" as never, { httpStatus: 409, detail: "terminal_appearance_conflict" }); }),
      post: vi.fn(), put: vi.fn(), delete: vi.fn(async () => { throw new AppError("unavailable" as never, { httpStatus: 503, detail: "unavailable" }); }),
    };
    const request = desktopAppearanceRequest(api as never);
    const ok = await request("/api/terminal/appearance");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ revision: 1 });
    const conflict = await request("/api/terminal/appearance", { method: "PATCH", body: "{\"patch\":{}}" });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error: "terminal_appearance_conflict" });
    expect(api.patch).toHaveBeenCalledWith("/api/terminal/appearance", { patch: {} });
    expect((await request("/api/terminal/themes/x", { method: "DELETE" })).status).toBe(503);
  });

  it("the account look wins over the local picker; without it the local theme applies", () => {
    const paper = xtermTheme(BUILTIN_TERMINAL_THEMES.find((theme) => theme.id === "paper")!);
    expect(getDesktopTerminalXtermTheme("dark" as never, paper).background).toBe(paper.background);
    expect(getDesktopTerminalXtermTheme("dark" as never, null).background).not.toBe(paper.background);
  });
});
