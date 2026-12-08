// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInterviewDraft } from "../../../packages/contracts/src/discovery/interview.js";
import { DiscoverApp } from "../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, staticGate } from "../../gateway/discovery/helpers.js";

describe("Interviews analytics (78.8)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;

  beforeEach(async () => {
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0 });
    const pid = (await runtime.programmes!.create("owner_1", { title: "Finance ops", teams: ["Finance"], weeks: 6 })).programme.id;
    await runtime.interviews!.publish(pid, (await runtime.interviews!.create(pid, "owner_1", { ...defaultInterviewDraft(["Finance"]), title: "How we pay suppliers", goals: ["g"], topics: [{ id: "t", title: "T", required: true, questions: ["Q?"] }] })).id, 1);
  });
  afterEach(async () => { cleanup(); await runtime.close(); await handle.destroy(); });

  it("defaults to all programmes over 6 weeks and shows honest empty values", async () => {
    const app = new Hono().route("/api/discovery", runtime.routes);
    const client = createDiscoveryClient({ baseUrl: "http://g.test", headers: () => ({ "x-test-actor": "admin" }), fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init))) as typeof fetch });
    render(<DiscoverApp client={client} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Analytics" }));
    expect((await screen.findByLabelText("Scope") as HTMLSelectElement).value).toBe("all");
    expect(screen.getByText("All programmes · last 6 weeks")).toBeTruthy();
    expect(screen.getByText("no target yet")).toBeTruthy();
    expect(screen.getByText("0 of 0")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Sessions" }));
    expect(screen.getByText("No sessions in this window.")).toBeTruthy();
  });
});
