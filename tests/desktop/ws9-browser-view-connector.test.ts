import { afterEach, describe, expect, it, vi } from "vitest";
import { browserViewWsUrl, desktopBrowserViewConnector } from "../../desktop/src/renderer/src/features/chat/browser-view-connector.js";

/**
 * V3 on Electron Desktop: the live view opens on the selected computer's gateway the way the terminal
 * events socket does (session auth, `?runtime=` for a non-primary computer), plus the run's ticket.
 */
afterEach(() => { vi.unstubAllGlobals(); });

describe("Electron browser view connector", () => {
  it("builds the view URL on the selected computer", () => {
    expect(browserViewWsUrl("https://app.matrix-os.com/", "primary", "brun_1", "T".repeat(43)))
      .toBe(`wss://app.matrix-os.com/ws/browser/runs/brun_1/view?ticket=${"T".repeat(43)}`);
    expect(browserViewWsUrl("http://localhost:4000", "pr-12", "brun_1", "T".repeat(43)))
      .toBe(`ws://localhost:4000/ws/browser/runs/brun_1/view?ticket=${"T".repeat(43)}&runtime=pr-12`);
  });

  it("opens a WebSocket for the run", () => {
    const made: string[] = [];
    vi.stubGlobal("WebSocket", class { binaryType = ""; constructor(url: string) { made.push(url); } close() {} });
    desktopBrowserViewConnector("https://app.matrix-os.com", "primary")("brun_1", "T".repeat(43));
    expect(made).toEqual([`wss://app.matrix-os.com/ws/browser/runs/brun_1/view?ticket=${"T".repeat(43)}`]);
  });
});
