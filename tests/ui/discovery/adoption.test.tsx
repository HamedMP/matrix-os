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

describe("Adoption: readiness, maturity and playbooks (78.21, 78.24, 78.25)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;

  beforeEach(async () => {
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0 });
    await runtime.programmes!.create("owner_1", { title: "Finance ops", teams: ["Finance"], weeks: 6 });
  });
  afterEach(async () => { cleanup(); await runtime.close(); await handle.destroy(); });

  it("shows no score before answers, finishes readiness into a maturity level, and persists a playbook checkbox", async () => {
    const app = new Hono().route("/api/discovery", runtime.routes);
    const client = createDiscoveryClient({ baseUrl: "http://g.test", headers: () => ({ "x-test-actor": "admin" }), fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init))) as typeof fetch });
    render(<DiscoverApp client={client} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Adoption/ }));
    fireEvent.click(await screen.findByRole("tab", { name: "Maturity" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start readiness" }));
    fireEvent.click((await screen.findAllByRole("radio"))[1]!);
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    expect((await screen.findAllByText(/Level \d/)).length).toBeGreaterThan(0);
    expect(screen.getByRole("table", { name: "Maturity by area" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Playbooks" }));
    const box = (await screen.findAllByRole("checkbox"))[0]!;
    fireEvent.click(box);
    await waitFor(async () => expect(await handle.db.selectFrom("discovery_playbook_progress").select("item_key").execute()).toHaveLength(1));
  });
});

describe("Adoption: versioned report (78.26)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;

  beforeEach(async () => {
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0 });
    await runtime.programmes!.create("owner_1", { title: "Finance ops", teams: ["Finance"], weeks: 6 });
  });
  afterEach(async () => { cleanup(); await runtime.close(); await handle.destroy(); });

  it("creates v1 and v2, lists them with participant counts, compares and links the PDF", async () => {
    const app = new Hono().route("/api/discovery", runtime.routes);
    const client = createDiscoveryClient({ baseUrl: "http://g.test", headers: () => ({ "x-test-actor": "admin" }), fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init))) as typeof fetch });
    render(<DiscoverApp client={client} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Adoption/ }));
    fireEvent.click(await screen.findByRole("tab", { name: "Report" }));
    expect(await screen.findByText("No report yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create report v1" }));
    expect(await screen.findByRole("article", { name: "Report v1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create report v2" }));
    expect(await screen.findByRole("article", { name: "Report v2" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Compared with v1" })).toBeTruthy();
    expect(screen.getAllByText(/0 participants/)).toHaveLength(2);
    const pdf = screen.getByRole("link", { name: /Download PDF/ });
    expect(pdf.getAttribute("href")).toMatch(/\/reports\/2\/pdf$/);
  });
});
