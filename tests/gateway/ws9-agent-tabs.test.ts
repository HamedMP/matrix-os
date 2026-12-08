import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserAgentTabEventSchema } from "@matrix-os/contracts";
import { registerBrowserLabRoutes } from "../../packages/gateway/src/browser-lab/routes.js";
import { createSharedBrowserBroker, type SharedBrowserDriverResult } from "../../packages/gateway/src/shared-browser/broker.js";

const ownerId = "owner";
const computerId = "computer-1";
const tabId = "chrome-1";
const binding = { ownerId, chatId: "chat-1", runId: "run-1", harness: "pi" as const };
const tab = { computerId, tabId, agent: true, phase: "agent", url: "https://example.com/", title: "Example" };

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function fixture() {
  const app = new Hono();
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
  return {
    app, broker, driver, grant, lab, signal, setHumanControl,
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
