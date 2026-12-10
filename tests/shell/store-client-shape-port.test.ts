// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebStorePort } from "../../shell/src/components/store/web-store-port";

afterEach(() => { vi.unstubAllGlobals(); });

// ENG-764 Codex r10 P1-2. Outcome: Web Desktop, Web Canvas and Web Mobile get the Store's newer
// answer fields (an unsettled app's mark, the release a blocked plan is about). Fault: the gateway
// adds them only for a client that says it reads them, and the Web transport did not say so.
describe("Web Store transport: the answer shape it asks for", () => {
  it("says it reads shape 2 on Store reads and writes, and keeps the JSON headers", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({}));
    vi.stubGlobal("fetch", fetchMock);
    const port = createWebStorePort(() => undefined, () => undefined, { baseUrl: "https://computer.example/" });
    const signal = new AbortController().signal;
    await port.installed(signal);
    await port.installPlan("aaaaaaaaaaaa:garden-planner", signal);
    await port.orgAction("org_acme", { type: "set_approval", listingId: "aaaaaaaaaaaa:garden-planner", enabled: false, baseRevision: 2 });
    await port.uninstall("garden-planner");

    const headers = fetchMock.mock.calls.map(call => new Headers(call[1]?.headers));
    expect(headers.map(h => h.get("x-matrix-store-client-shape"))).toEqual(["2", "2", "2", "2"]);
    expect(headers.map(h => h.get("accept"))).toEqual(Array(4).fill("application/json"));
    expect(headers.map(h => h.get("content-type"))).toEqual([null, "application/json", "application/json", "application/json"]);
  });

  it("sends it to the Store only: the integration inventory is another API", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json([]));
    vi.stubGlobal("fetch", fetchMock);
    const port = createWebStorePort(() => undefined, () => undefined, { baseUrl: "https://computer.example/" });
    await port.connections(new AbortController().signal);
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).has("x-matrix-store-client-shape")).toBe(false);
  });
});
