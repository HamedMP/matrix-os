// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";

vi.mock("@/hooks/useTheme", () => ({ useTheme: () => ({ mode: "dark" }) }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://gateway.test" }));

const { TerminalAccountAppearanceSync, TerminalThemeFooterControl } = await import("../../shell/src/components/terminal/TerminalAccountAppearance");
const { useTerminalSettings } = await import("../../shell/src/stores/terminal-settings");

const doc = (appearance = DEFAULT_TERMINAL_APPEARANCE, revision = 1) =>
  new Response(JSON.stringify({ revision, appearance, updatedAt: "2026-12-08T01:00:00.000Z" }), { status: 200 });

beforeEach(() => { useTerminalSettings.setState({ account: null }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("account terminal appearance in the Web Terminal", () => {
  it("flag on: every terminal takes the account look and the footer shows the gallery", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => (init?.method === "PATCH"
      ? doc({ ...DEFAULT_TERMINAL_APPEARANCE, darkThemeId: "forest" }, 2)
      : doc()));
    vi.stubGlobal("fetch", fetchMock);
    render(<><TerminalAccountAppearanceSync /><TerminalThemeFooterControl fallback={<span>legacy picker</span>} /></>);
    await waitFor(() => expect(useTerminalSettings.getState().account?.themeId).toBe("matrix-night"));
    expect(useTerminalSettings.getState().account).toMatchObject({ fontFamily: "Geist Mono", fontSize: 13, cursorStyle: "bar" });
    fireEvent.click(screen.getByRole("button", { name: "Terminal theme" }));
    fireEvent.click(screen.getByRole("option", { name: "Forest, dark" }));
    // Applied at once, before the server answers.
    expect(useTerminalSettings.getState().account?.themeId).toBe("forest");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("http://gateway.test/api/terminal/appearance", expect.objectContaining({ method: "PATCH" })));
    expect(screen.queryByText("legacy picker")).toBeNull();
  });

  it("flag off (503): the legacy picker stays and local settings are untouched", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "unavailable" }), { status: 503 })));
    const before = useTerminalSettings.getState().fontFamily;
    render(<><TerminalAccountAppearanceSync /><TerminalThemeFooterControl fallback={<span>legacy picker</span>} /></>);
    await waitFor(() => expect(screen.getByText("legacy picker")).toBeTruthy());
    expect(useTerminalSettings.getState().account).toBeNull();
    expect(useTerminalSettings.getState().fontFamily).toBe(before);
  });

  it("never persists the account look", () => {
    useTerminalSettings.getState().setAccount({
      themeId: "paper", xtermTheme: {} as never, fontFamily: "x", fontSize: 13, ligatures: true, cursorStyle: "bar", cursorBlink: true,
    });
    const stored = window.localStorage.getItem("matrix-os-terminal-settings") ?? "";
    expect(stored).not.toContain("paper");
  });
});
