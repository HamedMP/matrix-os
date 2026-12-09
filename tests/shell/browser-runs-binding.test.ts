import { describe, expect, it, vi } from "vitest";

const { createShellBrowserRunsClient } = await import("@/components/browser-runs/bind-browser-runs");

describe("Web browser use binding", () => {
  // Fault: in a tab at /vm/<handle>, browser calls go to the root gateway and read another computer's runs.
  it("calls the gateway of the computer this tab shows, including its /vm/<handle> path", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, result: { runs: [], nextCursor: null } }), { status: 200 }));
    const client = createShellBrowserRunsClient("https://app.matrix-os.com/vm/alice", fetch as unknown as typeof globalThis.fetch);
    await client.list({ limit: 10 });
    expect(fetch).toHaveBeenCalledWith("https://app.matrix-os.com/vm/alice/api/v1/browser.runs.list", expect.objectContaining({ method: "POST" }));
  });
});
