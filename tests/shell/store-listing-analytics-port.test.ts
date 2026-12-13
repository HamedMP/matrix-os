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

// Codex r7 P2-3. Fault: New version reopened the submitted draft instead of starting the next one.
describe("Web Store transport: new version draft", () => {
  it("asks for a new-version draft only when told to", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({}));
    vi.stubGlobal("fetch", fetchMock);
    const port = createWebStorePort(() => undefined, () => undefined, { baseUrl: "https://computer.example/" });
    await port.draftCreate("garden-planner", { newVersion: true });
    await port.draftCreate("garden-planner");
    expect(fetchMock.mock.calls.map(call => JSON.parse(String(call[1]?.body)))).toEqual([
      { type: "create", appSlug: "garden-planner", newVersion: true },
      { type: "create", appSlug: "garden-planner" },
    ]);
  });
});
