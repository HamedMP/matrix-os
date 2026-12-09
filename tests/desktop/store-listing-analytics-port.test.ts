import { describe, expect, it, vi } from "vitest";
import { createElectronStorePort } from "@desktop/renderer/src/features/store/electron-store-port";
import type { ApiClient } from "@desktop/renderer/src/lib/api";

// Codex r7 P1-7. Fault: Electron Desktop's Store transport had no analytics read, so the Store
// client answered "not recorded" for every listing without asking the computer.
describe("Electron Store transport: listing analytics", () => {
  it("asks the connected computer's runtime for the listing's analytics", async () => {
    const report = { listingId: "aaaaaaaaaaaa:garden-planner", days: 30 };
    const get = vi.fn(async () => report);
    const forRuntime = vi.fn(() => ({ get }));
    const port = createElectronStorePort({ forRuntime } as unknown as ApiClient, "primary", "app.matrix-os.com", () => undefined);
    const signal = new AbortController().signal;
    expect(await port.listingAnalytics?.("aaaaaaaaaaaa:garden-planner", signal)).toEqual(report);
    expect(forRuntime).toHaveBeenCalledWith("primary");
    expect(get).toHaveBeenCalledWith("/api/store/publisher/listings/aaaaaaaaaaaa%3Agarden-planner/analytics", expect.objectContaining({ signal }));
  });
});
