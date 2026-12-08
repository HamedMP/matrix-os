// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInterviewDraft } from "../../../packages/contracts/src/discovery/interview.js";
import { DiscoverApp } from "../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import type { DiscoveryAnalysisPort } from "../../../packages/gateway/src/discovery/analysis-service.js";
import { createTestDb, headerActor, startAsInvitedMember, staticGate } from "../../gateway/discovery/helpers.js";

const draft = { ...defaultInterviewDraft(["Finance"]), title: "How we pay suppliers", goals: ["Map it"], topics: [{ id: "receiving", title: "Receiving invoices", required: true, questions: ["Where does an invoice arrive first?"] }] };

describe("Results and Responses tabs (78.7, 78.3)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;

  async function setup(analysis: DiscoveryAnalysisPort | null) {
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, analysis, workerIntervalMs: 0 });
    const { programme } = await runtime.programmes!.create("owner_1", { title: "Finance ops discovery", teams: ["Finance"], weeks: 6 });
    const interview = await runtime.interviews!.publish(programme.id, (await runtime.interviews!.create(programme.id, "owner_1", draft)).id, 1);
    const sessions = (runtime as unknown as { routes: Hono }).routes;
    const app = new Hono().route("/api/discovery", sessions);
    const call = async (path: string, body: unknown) => (await app.request(new Request(`http://g.test/api/discovery${path}`, { method: "POST", headers: { "content-type": "application/json", "x-test-actor": "member:jonas" }, body: JSON.stringify(body) }))).json();
    let s = await (await startAsInvitedMember(app, runtime, programme.id, interview.id, "member:jonas")).json();
    s = await call(`/sessions/${s.id}/answers`, { baseRevision: s.revision, text: "It lands in the AP inbox and waits for the buyer" });
    await call(`/sessions/${s.id}/share`, { baseRevision: s.revision, showName: false, keepAudio: false });
    await runtime.analysis!.drain();
  }

  function client() {
    const app = new Hono().route("/api/discovery", runtime.routes);
    return createDiscoveryClient({ baseUrl: "http://g.test", headers: () => ({ "x-test-actor": "admin" }), fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init))) as typeof fetch });
  }

  async function openTab(name: string) {
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
    fireEvent.click(await screen.findByRole("button", { name: /How we pay suppliers/ }));
    fireEvent.click(await screen.findByRole("tab", { name }));
  }

  afterEach(async () => { cleanup(); await runtime.close(); await handle.destroy(); });

  it("shows findings with their quote chips and topic coverage once Ledger has analysed", async () => {
    await setup({ analyzeSession: async () => ({ findings: [{ statement: "Invoices wait for the buyer", kind: "wait", importance: "key", evidence: [{ quote: "waits for the buyer" }] }] }) });
    await openTab("Results");
    expect(await screen.findByText("Invoices wait for the buyer")).toBeTruthy();
    expect(screen.getByText("Quote · a participant")).toBeTruthy();
    expect(screen.getByText("1 of 1")).toBeTruthy();
    expect(screen.getByText("Receiving invoices")).toBeTruthy();
    expect(screen.getAllByText("100%").length).toBeGreaterThan(0);
  });

  it("says plainly that Ledger has not analysed yet instead of showing zero findings as a result", async () => {
    await setup(null);
    await openTab("Results");
    expect(await screen.findByText(/Ledger has not analysed these interviews yet/)).toBeTruthy();
    expect(screen.getByText("waiting for analysis")).toBeTruthy();
  });

  it("holds shared transcripts back until 3 people have shared, so nobody can be singled out", async () => {
    await setup(null);
    await openTab("Responses");
    expect(await screen.findByText("Transcripts appear once 3 people have shared")).toBeTruthy();
    expect(screen.getByText("2 more people need to share, so nobody can be singled out.")).toBeTruthy();
    expect(screen.queryByText(/It lands in the AP inbox/)).toBeNull();
    expect(screen.queryByText(/Member/)).toBeNull();
  });
});
