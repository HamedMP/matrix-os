import { describe, expect, it, vi } from "vitest";
import { browserRunsClientFor } from "../../../packages/client/src/browser/runs-transport.js";
import { bindBrowserRunsClient, browserRunsClient, createBrowserRunsFixtureClient } from "../../../packages/ui/src/browser-runs/index.js";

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
});
