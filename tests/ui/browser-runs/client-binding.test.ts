import { describe, expect, it, vi } from "vitest";
import { browserRunsClientFor } from "../../../packages/client/src/browser/runs-transport.js";
import { bindBrowserRunsClient, boundBrowserRunsClient, browserRunsClient, createBrowserRunsFixtureClient } from "../../../packages/ui/src/browser-runs/index.js";

describe("browser runs client swap", () => {
  it("maps every client method onto its browser.* operation", async () => {
    const call = vi.fn(async () => ({}));
    const client = browserRunsClientFor({ call } as never);
    await client.list({ chatId: "c1" });
    await client.decide({ runId: "r", approvalId: "a", decision: "allow_once", via: "studio" });
    await client.agentAccess.list();
    await client.agentAccess.setMode({ mode: "risky" });
    await client.preapprovals.revoke({ rabbitId: "r", routineId: "t" });
    expect(call.mock.calls.map(([name]) => name)).toEqual([
      "browser.runs.list", "browser.runs.decide", "browser.agentAccess.list", "browser.agentAccess.setMode", "browser.preapprovals.revoke",
    ]);
  });

  // Fault: after sign-out the next account keeps reading the previous gateway's runs.
  it("uses the bound gateway client, and falls back to the fixture after unbind", () => {
    const fixture = browserRunsClient();
    const bound = createBrowserRunsFixtureClient();
    const unbind = bindBrowserRunsClient(bound);
    expect(browserRunsClient()).toBe(bound);
    unbind();
    expect(browserRunsClient()).toBe(fixture);
  });

  // Fault: the Browser tab shows fixture runs to a user before a host binds the gateway.
  it("exposes the bound gateway client only, never the fixture", () => {
    expect(boundBrowserRunsClient()).toBeNull();
    const gateway = createBrowserRunsFixtureClient();
    const release = bindBrowserRunsClient(gateway);
    expect(boundBrowserRunsClient()).toBe(gateway);
    release();
    expect(boundBrowserRunsClient()).toBeNull();
  });

  // Fault: a Chat that closes drops the Studio root's binding and the screens fall back to demo data.
  it("keeps the host's binding when another mount releases its own", () => {
    const gateway = createBrowserRunsFixtureClient();
    const releaseRoot = bindBrowserRunsClient(gateway);
    const releaseChat = bindBrowserRunsClient(gateway);
    releaseChat();
    releaseChat();
    expect(browserRunsClient()).toBe(gateway);
    releaseRoot();
    expect(browserRunsClient()).not.toBe(gateway);
  });
});
