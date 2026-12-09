import { describe, expect, it, vi } from "vitest";
import type { BrowserAgentTabEvent } from "@matrix-os/contracts";
import {
  BrowserAgentTabsError,
  createBrowserAgentTabsClient,
} from "../../packages/ui/src/browser-app/agent-tabs-client.js";

const gateway = "https://computer.example";
const base = `${gateway}/api/ws9/browser/agent-tabs`;
const tab = { computerId: "computer-1", tabId: "tab-1", agent: true, phase: "agent", revision: 1 } as const;

function eventStream(events: BrowserAgentTabEvent[]) {
  const payload = events.map((event) => `id: ${event.revision}\nevent: browser.tab\ndata: ${JSON.stringify(event)}\n\n`).join("");
  const encoded = new TextEncoder().encode(`: heartbeat\n\n${payload}`);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < encoded.length; offset += 19) {
        controller.enqueue(encoded.slice(offset, offset + 19));
      }
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

describe("WS-9 agent tab client", () => {
  it("uses the typed list and control routes with bounded requests", async () => {
    const human = { ...tab, phase: "human", revision: 3 };
    const agent = { ...tab, revision: 5 };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ revision: 1, tabs: [tab] }))
      .mockResolvedValueOnce(Response.json(human))
      .mockResolvedValueOnce(Response.json(agent));
    const client = createBrowserAgentTabsClient(gateway, fetcher);
    await expect(client.list()).resolves.toEqual({ revision: 1, tabs: [tab] });
    await expect(client.takeControl(tab.tabId)).resolves.toEqual(human);
    await expect(client.handBack(tab.tabId)).resolves.toEqual(agent);
    expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [base, "GET"], [`${base}/tab-1/take-control`, "POST"], [`${base}/tab-1/hand-back`, "POST"],
    ]);
    for (const [, init] of fetcher.mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("drops duplicate and older revisions per tab while preserving other tabs and computers", async () => {
    const human = { ...tab, phase: "human", revision: 8, title: "Résumé" } as const;
    const secondTab = { ...tab, tabId: "tab-2", revision: 3 };
    const otherComputer = { ...tab, computerId: "computer-2", revision: 2 };
    const back = { ...tab, phase: "resuming", revision: 9 } as const;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(eventStream([
      human, { ...tab, revision: 7 }, secondTab, human, otherComputer, back,
    ]));
    const client = createBrowserAgentTabsClient(gateway, fetcher);
    const seen: BrowserAgentTabEvent[] = [];
    await client.subscribe((event) => seen.push(event), { afterRevision: 1 });
    expect(seen).toEqual([human, secondTab, otherComputer, back]);
    expect(fetcher).toHaveBeenCalledWith(`${base}/events`, expect.objectContaining({
      headers: { accept: "text/event-stream", "last-event-id": "1" },
      signal: expect.any(AbortSignal),
    }));
  });

  it("cancels the event stream when the caller aborts", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, {
      headers: { "content-type": "text/event-stream" },
    }));
    const controller = new AbortController();
    const client = createBrowserAgentTabsClient(gateway, fetcher);
    const seen = vi.fn();
    const watching = client.subscribe(seen, { signal: controller.signal });
    await vi.waitFor(() => expect(body.locked).toBe(true));
    controller.abort();
    await watching;
    expect(cancel).toHaveBeenCalledOnce();
    expect(seen).not.toHaveBeenCalled();
  });

  it("reports generic typed errors for rejected, malformed and expired requests", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: "Private details" }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ phase: "human", revision: "wrong" }))
      .mockResolvedValueOnce(Response.json({ error: "resync_required" }, { status: 409 }));
    const client = createBrowserAgentTabsClient(gateway, fetcher);
    await expect(client.list()).rejects.toEqual(new BrowserAgentTabsError("forbidden", 403));
    await expect(client.takeControl(tab.tabId)).rejects.toEqual(new BrowserAgentTabsError("invalid_response", 200));
    await expect(client.subscribe(vi.fn(), { afterRevision: 8 })).rejects.toEqual(new BrowserAgentTabsError("resync_required", 409));
  });
});
