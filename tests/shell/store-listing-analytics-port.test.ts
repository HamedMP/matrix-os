// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebStorePort } from "../../shell/src/components/store/web-store-port";

afterEach(() => { vi.unstubAllGlobals(); });

// Codex r7 P1-7. Fault: the web hosts' Store transport had no analytics read, so the Store client
// answered "not recorded" for every listing without asking the computer.
describe("Web Store transport: listing analytics", () => {
  it("asks the selected computer's gateway for the listing's analytics", async () => {
    const report = { listingId: "aaaaaaaaaaaa:garden-planner", days: 30 };
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(report));
    vi.stubGlobal("fetch", fetchMock);
    const port = createWebStorePort(() => undefined, () => undefined, { baseUrl: "https://computer.example/" });
    expect(await port.listingAnalytics?.("aaaaaaaaaaaa:garden-planner", new AbortController().signal)).toEqual(report);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe("https://computer.example/api/store/publisher/listings/aaaaaaaaaaaa%3Agarden-planner/analytics");
  });
});
