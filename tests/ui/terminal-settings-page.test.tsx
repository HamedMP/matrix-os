// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { engineStatusLine } from "../../packages/ui/src/terminal-engine";
import { registerTerminalSettings } from "../../packages/ui/src/terminal-appearance";

afterEach(cleanup);

describe("Settings → Terminal", () => {
  it('engine row reads "Engine: Zellij · herdr-core 0.1.23 ready"', () => {
    expect(engineStatusLine({ engine: "zellij", herdr: { ready: true, version: "0.1.23", managed: true }, observedAt: "2026-12-08T01:00:00.000Z" }))
      .toBe("Engine: Zellij · herdr-core 0.1.23 ready");
    expect(engineStatusLine({ engine: "herdr", herdr: { ready: false, reason: "not_running" }, observedAt: "2026-12-08T01:00:00.000Z" }))
      .toBe("Engine: herdr-core · herdr-core not running");
  });

  it("registers a Workspace page behind studio_v2_terminals and renders the looks panel", async () => {
    const request = vi.fn(async (path: string) => new Response(JSON.stringify(
      path === "/api/terminal/engine"
        ? { engine: "zellij", herdr: { ready: true, version: "0.1.23", managed: true }, observedAt: "2026-12-08T01:00:00.000Z" }
        : path === "/api/terminal/themes" ? { themes: [] }
          : { revision: 1, appearance: DEFAULT_TERMINAL_APPEARANCE, updatedAt: "2026-12-08T01:00:00.000Z" },
    ), { status: 200 }));
    const register = vi.fn(() => () => undefined);
    registerTerminalSettings(register, { request, mode: () => "dark" });
    const page = register.mock.calls[0]![0] as unknown as { id: string; group: string; flag: string; load(): Promise<React.ComponentType<{ context: Record<string, unknown> }>> };
    expect(page).toMatchObject({ id: "terminal", group: "workspace", flag: "studio_v2_terminals" });
    const Page = await page.load();
    render(<Page context={{}} />);
    await waitFor(() => expect(screen.getByLabelText("Terminal engine").textContent).toBe("Engine: Zellij · herdr-core 0.1.23 ready"));
    expect(await screen.findByRole("listbox", { name: "Themes" })).toBeTruthy();
  });
});
