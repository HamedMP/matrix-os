// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { BUILTIN_TERMINAL_THEMES } from "@matrix-os/terminal-themes";
import { useTerminalLooks, type AppearanceRequest } from "../../packages/ui/src/terminal-appearance";

afterEach(cleanup);

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

function Harness({ request, changes }: { request: AppearanceRequest; changes: (onChange: (revision: number) => void) => () => void }) {
  const looks = useTerminalLooks(request, "dark", { changes });
  return <span data-testid="dark">{looks.state.status === "ready" ? looks.state.appearance.darkThemeId : ""}</span>;
}

// Fault detected (Codex P1-10 on #4094): the gateway announced terminal-appearance:changed
// but no client listened, so other open windows kept the old look until they regained focus.
describe("terminal appearance change events", () => {
  it("a newer announced revision refetches the look; an older or equal one does not", async () => {
    let revision = 1;
    let darkThemeId = "matrix-night";
    const request = vi.fn<AppearanceRequest>(async (path) => json(path === "/api/terminal/themes"
      ? { themes: [] }
      : { revision, appearance: { ...DEFAULT_TERMINAL_APPEARANCE, darkThemeId }, updatedAt: "2026-12-08T10:00:00.000Z" }));
    let announce: (revision: number) => void = () => undefined;
    const unsubscribe = vi.fn();
    const changes = vi.fn((onChange: (revision: number) => void) => { announce = onChange; return unsubscribe; });
    const view = render(<Harness request={request} changes={changes} />);
    await waitFor(() => expect(screen.getByTestId("dark").textContent).toBe("matrix-night"));
    const appearanceReads = () => request.mock.calls.filter(([path]) => path === "/api/terminal/appearance").length;
    const before = appearanceReads();

    act(() => announce(1));
    expect(appearanceReads()).toBe(before);

    revision = 2;
    darkThemeId = "forest";
    act(() => announce(2));
    await waitFor(() => expect(screen.getByTestId("dark").textContent).toBe("forest"));
    expect(appearanceReads()).toBe(before + 1);

    view.unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });
});

// Fault detected (Codex review r2 P1-7): an edited palette had no client reload, and a save
// made while this window was disconnected was picked up only by a later focus event.
describe("terminal theme change events and reconnects", () => {
  const custom = (background: string) => ({
    ...BUILTIN_TERMINAL_THEMES[1]!, id: "my-night", name: "My Night", source: "user" as const, background,
  });

  function LooksHarness(props: {
    request: AppearanceRequest;
    themeChanges?: (onChange: () => void) => () => void;
    connectionEpoch?: number;
  }) {
    const looks = useTerminalLooks(props.request, "dark", {
      ...(props.themeChanges ? { themeChanges: props.themeChanges } : {}),
      ...(props.connectionEpoch !== undefined ? { connectionEpoch: props.connectionEpoch } : {}),
    });
    return (
      <>
        <span data-testid="background">{looks.look?.background ?? ""}</span>
        <span data-testid="dark">{looks.state.status === "ready" ? looks.state.appearance.darkThemeId : ""}</span>
      </>
    );
  }

  function server() {
    const state = { background: "#101010", darkThemeId: "my-night", revision: 1 };
    const request = vi.fn<AppearanceRequest>(async (path) => json(path === "/api/terminal/themes"
      ? { themes: [custom(state.background)] }
      : { revision: state.revision, appearance: { ...DEFAULT_TERMINAL_APPEARANCE, darkThemeId: state.darkThemeId }, updatedAt: "2026-12-08T10:00:00.000Z" }));
    const reads = (path: string) => request.mock.calls.filter(([called]) => called === path).length;
    return { state, request, reads };
  }

  it("terminal-themes:changed reloads the owner's themes, so an edited selected palette repaints", async () => {
    const { state, request, reads } = server();
    let announce: () => void = () => undefined;
    const unsubscribe = vi.fn();
    const themeChanges = vi.fn((onChange: () => void) => { announce = onChange; return unsubscribe; });
    const view = render(<LooksHarness request={request} themeChanges={themeChanges} />);
    await waitFor(() => expect(screen.getByTestId("background").textContent).toBe("#101010"));
    const before = reads("/api/terminal/themes");

    state.background = "#202020";
    act(() => announce());
    await waitFor(() => expect(screen.getByTestId("background").textContent).toBe("#202020"));
    expect(reads("/api/terminal/themes")).toBe(before + 1);

    view.unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("a new connection epoch reloads both the look and the themes; the first epoch and re-renders do not", async () => {
    const { state, request, reads } = server();
    const view = render(<LooksHarness request={request} connectionEpoch={1} />);
    await waitFor(() => expect(screen.getByTestId("background").textContent).toBe("#101010"));
    const appearanceBefore = reads("/api/terminal/appearance");
    const themesBefore = reads("/api/terminal/themes");

    view.rerender(<LooksHarness request={request} connectionEpoch={1} />);
    expect(reads("/api/terminal/appearance")).toBe(appearanceBefore);

    // Saved elsewhere while this window was disconnected.
    state.revision = 2;
    state.darkThemeId = "forest";
    state.background = "#303030";
    view.rerender(<LooksHarness request={request} connectionEpoch={2} />);
    await waitFor(() => expect(screen.getByTestId("dark").textContent).toBe("forest"));
    await waitFor(() => expect(reads("/api/terminal/themes")).toBe(themesBefore + 1));
    expect(reads("/api/terminal/appearance")).toBe(appearanceBefore + 1);
  });
});
