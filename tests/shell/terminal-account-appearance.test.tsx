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

  it("closing one Terminal window keeps the account look in the others; closing the last clears it", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => (init?.method === "PATCH"
      ? doc({ ...DEFAULT_TERMINAL_APPEARANCE, darkThemeId: "forest" }, 2)
      : doc()));
    vi.stubGlobal("fetch", fetchMock);
    const first = render(<TerminalAccountAppearanceSync />);
    const second = render(<><TerminalAccountAppearanceSync /><TerminalThemeFooterControl fallback={<span>legacy picker</span>} /></>);
    await waitFor(() => expect(useTerminalSettings.getState().account?.themeId).toBe("matrix-night"));
    // One owner loads the shared look.
    expect(fetchMock.mock.calls.filter(([url, init]) => url.endsWith("/api/terminal/appearance") && (!init?.method || init.method === "GET"))).toHaveLength(1);
    first.unmount();
    await waitFor(() => expect(screen.getByRole("button", { name: "Terminal theme" })).toBeTruthy());
    expect(useTerminalSettings.getState().account?.themeId).toBe("matrix-night");
    // The surviving window still changes the look.
    fireEvent.click(screen.getByRole("button", { name: "Terminal theme" }));
    fireEvent.click(await screen.findByRole("option", { name: "Forest, dark" }));
    await waitFor(() => expect(useTerminalSettings.getState().account?.themeId).toBe("forest"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("http://gateway.test/api/terminal/appearance", expect.objectContaining({ method: "PATCH" })));
    second.unmount();
    expect(useTerminalSettings.getState().account).toBeNull();
  });

  it("closing the window that owns the look keeps unsaved edits and the open conflict in the other window", async () => {
    let patches = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PATCH") return doc(DEFAULT_TERMINAL_APPEARANCE, patches === 0 ? 1 : 2);
      patches += 1;
      if (patches === 1) return new Response(JSON.stringify({ error: "terminal_appearance_conflict", latestRevision: 2 }), { status: 409 });
      return doc({ ...DEFAULT_TERMINAL_APPEARANCE, darkThemeId: "forest" }, 3);
    });
    vi.stubGlobal("fetch", fetchMock);
    const reads = () => fetchMock.mock.calls.filter(([, init]) => !init?.method || init.method === "GET").length;
    const first = render(<TerminalAccountAppearanceSync />);
    render(<><TerminalAccountAppearanceSync /><TerminalThemeFooterControl fallback={<span>legacy picker</span>} /></>);
    fireEvent.click(await screen.findByRole("button", { name: "Terminal theme" }));
    fireEvent.click(await screen.findByRole("option", { name: "Forest, dark" }));
    await screen.findByText("Changed on another device");
    const readsBefore = reads();
    first.unmount();
    // The next window takes over and reloads; the user's edit and the conflict stay.
    await waitFor(() => expect(reads()).toBeGreaterThan(readsBefore));
    await waitFor(() => expect(useTerminalSettings.getState().account?.themeId).toBe("forest"));
    expect(screen.getByText("Changed on another device")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    await waitFor(() => expect(patches).toBe(2));
    const lastPatch = fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH").at(-1)!;
    expect(JSON.parse(String(lastPatch[1]!.body))).toMatchObject({ baseRevision: 2, patch: { darkThemeId: "forest" } });
  });

  it("the theme panel opens outside the narrow, clipped sessions sidebar", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => doc()));
    render(
      <>
        <TerminalAccountAppearanceSync />
        <aside data-testid="sidebar" style={{ width: 280, overflow: "hidden" }}>
          <TerminalThemeFooterControl fallback={<span>legacy picker</span>} />
        </aside>
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Terminal theme" }));
    const panel = await screen.findByRole("dialog", { name: "Terminal theme" });
    expect(screen.getByTestId("sidebar").contains(panel)).toBe(false);
    expect(panel.style.zIndex).toBe("11000");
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
