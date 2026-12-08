// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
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
