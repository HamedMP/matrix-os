// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore, type AgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services";
import { createAgentsTestDb, OWNER, terminalItem } from "../../gateway/agents/support";
import { gatewayTransport } from "./support";

// Fault detected: spec 2782 inbox events missing, carrying item text, or a failing
// capture breaking an inbox action.
describe("inbox product events (spec 2782)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let store: AgentsInboxStore | null = null;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main" });
  });
  afterEach(async () => {
    cleanup();
    store?.stop();
    store = null;
    await services.close();
    await fixture.close();
  });

  it("captures opened and each action with kind, action, surface and latency only", async () => {
    let clock = 1_000;
    const capture = vi.fn();
    store = createAgentsInboxStore({
      computers: [{ computerId: "main", name: "Main computer", client: createAgentsClient(gatewayTransport(services)) }],
      now: () => clock, analytics: { surface: "web_desktop", capture },
    });
    render(<AgentsPage store={store} onOpen={() => undefined} device="mac" />);
    expect(capture).toHaveBeenCalledWith("agents_inbox_opened", { surface: "web_desktop" });
    const item = (await services.inbox.upsert(OWNER, terminalItem("w1:t1", { title: "secret title", preview: "secret preview" })))!;
    store.act("main", item, { type: "dismiss", baseRevision: item.revision }).then(() => undefined, () => undefined);
    clock += 120;
    await vi.waitFor(() => expect(capture).toHaveBeenCalledWith("agents_inbox_action", { kind: item.kind, action: "dismiss", surface: "web_desktop", latency_ms: 120 }));
    expect(JSON.stringify(capture.mock.calls)).not.toContain("secret");
  });

  it("a throwing capture never fails the action", async () => {
    store = createAgentsInboxStore({
      computers: [{ computerId: "main", name: "Main computer", client: createAgentsClient(gatewayTransport(services)) }],
      analytics: { surface: "web_desktop", capture: () => { throw new Error("posthog down"); } },
    });
    const item = (await services.inbox.upsert(OWNER, terminalItem("w1:t2")))!;
    await expect(store.act("main", item, { type: "dismiss", baseRevision: item.revision })).resolves.toMatchObject({ state: "dismissed" });
  });
});
