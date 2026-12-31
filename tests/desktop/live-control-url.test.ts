import { describe, expect, it } from "vitest";
import { buildLiveControlWsUrl } from "../../desktop/src/renderer/src/features/live-control/live-control-url.js";

// Outcome: Electron Desktop reaches the selected computer's Live Control socket,
// and never puts a credential in the address (the trusted core adds it as a header).
describe("Electron Live Control socket address", () => {
  it("targets the primary computer with no query at all", () => {
    expect(buildLiveControlWsUrl("https://app.matrix-os.com/", "primary")).toBe("wss://app.matrix-os.com/ws/live-control");
    expect(buildLiveControlWsUrl("http://localhost:4000", "primary")).toBe("ws://localhost:4000/ws/live-control");
  });
  it("selects another computer by its runtime slot only", () => {
    const url = new URL(buildLiveControlWsUrl("https://app.matrix-os.com", "owned-ab 1"));
    expect(url.pathname).toBe("/ws/live-control");
    expect([...url.searchParams.keys()]).toEqual(["runtime"]);
    expect(url.searchParams.get("runtime")).toBe("owned-ab 1");
    expect(url.searchParams.has("token")).toBe(false);
  });
});
