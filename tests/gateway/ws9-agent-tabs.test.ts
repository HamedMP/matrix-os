import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserAgentTabEventSchema, type BrowserAgentTabEvent } from "@matrix-os/contracts";
import { registerBrowserLabRoutes } from "../../packages/gateway/src/browser-lab/routes.js";
import { registerWs9Routes } from "../../packages/gateway/src/server/ws9-routes.js";
import {
  markAuthContextReady,
  markDelegatedRunPrincipal,
  markVerifiedRuntimeBearer,
  setPlatformVerifiedPrincipal,
} from "../../packages/gateway/src/request-principal.js";
import { createSharedBrowserBroker, type SharedBrowserDriverResult } from "../../packages/gateway/src/shared-browser/broker.js";

const ownerId = "owner";
const computerId = "computer-1";
const tabId = "chrome-1";
const binding = { ownerId, chatId: "chat-1", runId: "run-1", harness: "pi" as const };
const tab = { computerId, tabId, agent: true, phase: "agent", url: "https://example.com/", title: "Example" };

const base = "/api/ws9/browser/agent-tabs";
const ownerHeaders = { "x-test-principal": "owner" };
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function fixture() {
  const app = new Hono();
  app.use(`${base}/*`, async (c, next) => {
    markAuthContextReady(c);
    switch (c.req.header("x-test-principal")) {
      case "owner": setPlatformVerifiedPrincipal(c, ownerId); break;
      case "other": setPlatformVerifiedPrincipal(c, "other"); break;
      case "token": markVerifiedRuntimeBearer(c); break;
      case "delegated":
        setPlatformVerifiedPrincipal(c, ownerId);
        markDelegatedRunPrincipal(c);
        break;
    }
    await next();
  });
  const ids: string[] = [];
  let onTabsChanged: (() => void) | undefined;
  const driver = {
    execute: vi.fn(async (): Promise<SharedBrowserDriverResult> => {
      if (!ids.includes(tabId)) {
        ids.push(tabId);
        onTabsChanged?.();
      }
      return { success: true, observationId: "observation-1", targetId: tabId, url: tab.url, title: tab.title };
    }),
    invalidateObservation: vi.fn(),
    detach: vi.fn(async () => {}),
    agentTabIds: () => ids,
    subscribeAgentTabs: (listener: () => void) => {
      onTabsChanged = listener;
      return () => { onTabsChanged = undefined; };
    },
  };
  const setHumanControl = vi.fn(async (_enabled: boolean) => {});
  const broker = createSharedBrowserBroker({ ownerId, driver, setHumanControl });
  const signal = new AbortController().signal;
  const grant = broker.openRun(binding, signal);
  const lab = registerBrowserLabRoutes(app, {
    enabled: true, computerId, sharedBrowser: { broker, ownerId },
    deriveKey: () => Buffer.alloc(32),
    isAllowedOrigin: (origin) => origin === "https://owner.example",
  });
  cleanup.push(() => broker.close(), () => lab.close());
  const env = { MATRIX_FLAGS: "studio_v2,studio_v2_ws9", NODE_ENV: "production", MATRIX_USER_ID: ownerId };
  const ws9 = registerWs9Routes(app, { env, ownerId, browserAgentTabs: lab.agentTabs });
  cleanup.push(() => ws9.close());
  return {
    app, broker, driver, grant, lab, signal, setHumanControl, env, ws9,
    closeTab() {
      ids.splice(0);
      onTabsChanged?.();
    },
  };
}

describe("WS-9 agent tab projection", () => {
  it("publishes the owner's actual Chrome tab and its metadata when the agent observes it", async () => {
    const { broker, lab, signal } = fixture();
    expect(lab.agentTabs?.list()).toEqual({ revision: 0, tabs: [] });
    await broker.execute(binding, { action: "snapshot" }, signal);
    const listing = lab.agentTabs?.list();
    expect(listing).toEqual({ revision: expect.any(Number), tabs: [{ ...tab, revision: listing?.revision }] });
    expect(BrowserAgentTabEventSchema.parse(listing?.tabs[0])).toEqual(listing?.tabs[0]);
    expect(BrowserAgentTabEventSchema.safeParse({ ...listing?.tabs[0], runId: binding.runId }).success).toBe(false);
  });

  it("keeps revisions increasing across phase changes and removes closed tabs", async () => {
    const { broker, lab, signal, closeTab } = fixture();
    await broker.execute(binding, { action: "snapshot" }, signal);
    const initial = lab.agentTabs!.list();
    await broker.control(ownerId, { action: "takeover" });
    const manual = lab.agentTabs!.list();
    expect(manual.tabs[0]).toMatchObject({ tabId, phase: "human" });
    expect(manual.revision).toBeGreaterThan(initial.revision);
    closeTab();
    const closed = lab.agentTabs!.list();
    expect(closed.tabs).toEqual([]);
    expect(closed.revision).toBeGreaterThan(manual.revision);
  });
});

describe("WS-9 owner agent tab routes", () => {
  it("lists tabs and uses the broker gate for takeover and hand-back", async () => {
    const { app, broker, driver, signal, setHumanControl } = fixture();
    await broker.execute(binding, { action: "snapshot" }, signal);
    const list = await app.request(base, { headers: ownerHeaders });
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ tabs: [tab], revision: expect.any(Number) });

    setHumanControl.mockImplementationOnce(async () => {
      expect(broker.status().phase).toBe("pausing");
    });
    const takeover = await app.request(`${base}/${tabId}/take-control`, { method: "POST", headers: ownerHeaders });
    expect(takeover.status).toBe(200);
    expect(await takeover.json()).toMatchObject({ tabId, phase: "human" });
    await expect(broker.execute(binding, { action: "click", observationId: "observation-1", ref: "r1" }, AbortSignal.timeout(200)))
      .rejects.toMatchObject({ code: "browser_changed" });
    expect(driver.execute).toHaveBeenCalledOnce();

    setHumanControl.mockImplementationOnce(async () => {
      expect(broker.status().phase).toBe("resuming");
    });
    const resume = await app.request(`${base}/${tabId}/hand-back`, { method: "POST", headers: ownerHeaders });
    expect(resume.status).toBe(200);
    expect(await resume.json()).toMatchObject({ tabId, phase: "agent" });
    expect(setHumanControl.mock.calls).toEqual([[false], [true], [false]]);
    await expect(broker.execute(binding, { action: "snapshot" }, signal)).resolves.toMatchObject({ success: true });
  });

  it.each(["", "token", "delegated", "other"])("refuses requests using the %j principal", async (principal) => {
    const { app, broker } = fixture();
    const headers = { "x-test-principal": principal };
    const status = principal === "other" ? 403 : 401;
    for (const [path, method] of [[base, "GET"], [`${base}/${tabId}/take-control`, "POST"], [`${base}/${tabId}/hand-back`, "POST"]]) {
      const response = await app.request(path!, { method, headers });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error: status === 401 ? "unauthorized" : "forbidden" });
    }
    expect(broker.status().phase).toBe("idle");
  });

  it.each(["", "studio_v2", "studio_v2_ws9"])("fails closed with %j flags", async (flags) => {
    const { app, env } = fixture();
    env.MATRIX_FLAGS = flags;
    const response = await app.request(base, { headers: ownerHeaders });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });

  it("fails closed when the owner session has no browser runtime", async () => {
    const app = new Hono();
    app.use("*", async (c, next) => {
      markAuthContextReady(c);
      setPlatformVerifiedPrincipal(c, ownerId);
      await next();
    });
    const routes = registerWs9Routes(app, { env: { MATRIX_FLAGS: "studio_v2,studio_v2_ws9" }, ownerId });
    cleanup.push(() => routes.close());
    const response = await app.request(base, { headers: ownerHeaders });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });

  it("rejects malformed, oversized, foreign-origin and unknown tab controls", async () => {
    const { app, setHumanControl } = fixture();

    for (const [suffix, init, status, error] of [
      ["bad%20tab", {}, 400, "invalid_tab"],
      [tabId, { body: "x".repeat(4097) }, 413, "body_too_large"],
      [tabId, { headers: { origin: "https://other.example" } }, 403, "forbidden"],
      ["unknown", {}, 404, "not_found"],
    ] as const) {
      const response = await app.request(`${base}/${suffix}/take-control`, {
        method: "POST", ...init, headers: { ...ownerHeaders, ...("headers" in init ? init.headers : {}) },
      });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error });
    }
    expect(setHumanControl).not.toHaveBeenCalled();
  });

  it("returns a generic error when the input gate cannot acknowledge takeover", async () => {
    const { app, broker, signal, setHumanControl } = fixture();
    await broker.execute(binding, { action: "snapshot" }, signal);
    setHumanControl.mockRejectedValueOnce(new Error("/private/Chrome endpoint failed"));
    const response = await app.request(`${base}/${tabId}/take-control`, { method: "POST", headers: ownerHeaders });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
    expect(broker.status().phase).toBe("unavailable");
  });
});

async function readTabEvent(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<BrowserAgentTabEvent> {
  const { value, done } = await reader.read();
  expect(done).toBe(false);
  const event = new TextDecoder().decode(value);
  expect(event).toMatch(/^id: \d+\nevent: browser\.tab\ndata: [^\n]+\n\n$/);
  const data = event.split("\n")[2]!.slice("data: ".length);
  return BrowserAgentTabEventSchema.parse(JSON.parse(data));
}

describe("WS-9 agent tab watch feed", () => {
  it("streams the same ordered transitions to both watchers and replays after a cursor", async () => {
    const { app, broker, signal, ws9 } = fixture();
    await broker.execute(binding, { action: "snapshot" }, signal);
    const responses = await Promise.all([
      app.request(`${base}/events`, { headers: ownerHeaders }),
      app.request(`${base}/events`, { headers: ownerHeaders }),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
    }
    const readers = responses.map((response) => response.body!.getReader());
    const initial = await Promise.all(readers.map(readTabEvent));
    await app.request(`${base}/${tabId}/take-control`, { method: "POST", headers: ownerHeaders });
    await app.request(`${base}/${tabId}/hand-back`, { method: "POST", headers: ownerHeaders });
    const resume = await app.request(`${base}/events`, {
      headers: { ...ownerHeaders, "last-event-id": String(initial[0]!.revision) },
    });
    expect(resume.status).toBe(200);
    readers.push(resume.body!.getReader());
    const sequences = await Promise.all(readers.map(async (reader) => [
      await readTabEvent(reader), await readTabEvent(reader), await readTabEvent(reader), await readTabEvent(reader),
    ]));
    expect(initial[0]).toEqual(initial[1]);
    expect(sequences[0]).toEqual(sequences[1]);
    expect(sequences[0]).toEqual(sequences[2]);
    const events = [initial[0]!, ...sequences[0]!];
    expect(events.map((event) => event.phase)).toEqual(["agent", "pausing", "human", "resuming", "agent"]);
    for (const [index, event] of events.entries()) {
      expect(event.tabId).toBe(tabId);
      if (index > 0) expect(event.revision).toBeGreaterThan(events[index - 1]!.revision);
    }
    ws9.close();
    for (const reader of readers) expect((await reader.read()).done).toBe(true);
  });

  it("applies the owner gate and validates cursors before attaching watchers", async () => {
    const { app } = fixture();
    const path = `${base}/events`;
    expect((await app.request(path)).status).toBe(401);
    expect((await app.request(path, { headers: { ...ownerHeaders, "last-event-id": "foo" } })).status).toBe(400);
    const expired = await app.request(path, { headers: { ...ownerHeaders, "last-event-id": "99" } });
    expect(expired.status).toBe(409);
    expect(await expired.json()).toEqual({ error: "resync_required" });
  });

  it("caps watchers and frees abandoned connections on a stale sweep", async () => {
    vi.useFakeTimers();
    try {
      const { app } = fixture();
      const watch = () => app.request(`${base}/events`, { headers: ownerHeaders });
      const open = await Promise.all(Array.from({ length: 16 }, watch));
      expect(open.every((response) => response.status === 200)).toBe(true);
      expect((await watch()).status).toBe(503);
      await open[0]!.body!.cancel();
      expect((await watch()).status).toBe(200);
      await vi.advanceTimersByTimeAsync(60_000);
      const replacement = await watch();
      expect(replacement.status).toBe(200);
      await replacement.body!.cancel();
    } finally {
      vi.useRealTimers();
    }
  });
});
