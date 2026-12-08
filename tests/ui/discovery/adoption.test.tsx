// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DiscoverApp } from "../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, staticGate } from "../../gateway/discovery/helpers.js";

describe("Adoption: projects board and automations library (78.22, 78.23)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let ideaId: string;

  beforeEach(async () => {
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0 });
    const pid = (await runtime.programmes!.create("owner_1", { title: "Finance ops", teams: ["Finance"], weeks: 6 })).programme.id;
    const app = new Hono().route("/api/discovery", runtime.routes);
    const post = async (path: string, body: unknown) => (await app.request(new Request(`http://g.test/api/discovery/programmes/${pid}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-test-actor": "admin" }, body: JSON.stringify(body) }))).json();
    const idea = await post("/ideas", { title: "Supplier invoice coding", problem: "", teams: ["Finance"], impact: 3, effort: 1, hoursPerWeek: 26, valuePerYear: null, setupCost: null, risks: [], assumption: "", findingIds: [] });
    ideaId = idea.id;
    await post(`/ideas/${idea.id}/status`, { baseRevision: 1, status: "project" });
  });
  afterEach(async () => { cleanup(); await runtime.close(); await handle.destroy(); });

  it("moves a project card forward and lists the ported patterns", async () => {
    const app = new Hono().route("/api/discovery", runtime.routes);
    const client = createDiscoveryClient({ baseUrl: "http://g.test", headers: () => ({ "x-test-actor": "admin" }), fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init))) as typeof fetch });
    render(<DiscoverApp client={client} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Adoption/ }));
    const discovery = await screen.findByRole("listitem", { name: "Discovery" });
    expect(within(discovery).getByText("Supplier invoice coding")).toBeTruthy();
    fireEvent.click(within(discovery).getByRole("button", { name: "Move Supplier invoice coding forward" }));
    await waitFor(() => expect(within(screen.getByRole("listitem", { name: "Evaluation" })).getByText("Supplier invoice coding")).toBeTruthy());
    await waitFor(async () => expect((await handle.db.selectFrom("discovery_projects").select("stage").where("idea_id", "=", ideaId).executeTakeFirstOrThrow()).stage).toBe("evaluation"));

    fireEvent.click(screen.getByRole("tab", { name: "Automations library" }));
    expect(await screen.findByText("11 patterns")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 4, name: "Typical sequence" })).toBeTruthy();
  });
});
