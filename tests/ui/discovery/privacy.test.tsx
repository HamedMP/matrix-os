// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInterviewDraft } from "../../../packages/contracts/src/discovery/interview.js";
import { DiscoverApp } from "../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, staticGate } from "../../gateway/discovery/helpers.js";

const draft = { ...defaultInterviewDraft(["Finance"]), title: "How we pay suppliers", goals: ["g"], topics: [{ id: "t", title: "Receiving", required: true, questions: ["Where does it arrive?"] }] };

describe("Discovery settings, name requests and withdraw (78.33, 78.7b, 78.7c)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let actor: string;
  let gateway: Hono;
  let pid: string;
  let iid: string;

  function client() {
    return createDiscoveryClient({ baseUrl: "http://g.test", headers: () => ({ "x-test-actor": actor }), fetch: (async (input: RequestInfo | URL, init?: RequestInit) => gateway.request(new Request(input, init))) as typeof fetch });
  }
  async function share(member: string) {
    const post = async (path: string, body: unknown) => (await gateway.request(new Request(`http://g.test/api/discovery${path}`, { method: "POST", headers: { "content-type": "application/json", "x-test-actor": `member:${member}` }, body: JSON.stringify(body) }))).json();
    let s = await post(`/programmes/${pid}/interviews/${iid}/sessions`, { mode: "text", consent: { decision: "agreed", policyVersion: "2026-12-08" } });
    s = await post(`/sessions/${s.id}/answers`, { baseRevision: s.revision, text: "Invoices wait for the buyer" });
    await post(`/sessions/${s.id}/share`, { baseRevision: s.revision, showName: false, keepAudio: false });
  }

  beforeEach(async () => {
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
    actor = "admin";
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "Hamed's computer", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0,
      analysis: { analyzeSession: async () => ({ findings: [{ statement: "Invoices wait for the buyer", kind: "wait", importance: "key", evidence: [{ quote: "wait for the buyer" }] }] }) } });
    gateway = new Hono().route("/api/discovery", runtime.routes);
    pid = (await runtime.programmes!.create("owner_1", { title: "Finance ops", teams: ["Finance"], weeks: 6 })).programme.id;
    iid = (await runtime.interviews!.publish(pid, (await runtime.interviews!.create(pid, "owner_1", draft)).id, 1)).id;
  });
  afterEach(async () => { cleanup(); await runtime.close(); await handle.destroy(); });

  it("saves privacy settings and erases a person behind a typed DELETE", async () => {
    await share("jonas");
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Discovery settings/ }));
    expect(await screen.findByText("Privacy, consent and retention")).toBeTruthy();
    expect(screen.getByRole("switch", { name: /People review their transcript/ })).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("App to never record"), { target: { value: "Payroll" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect((await runtime.routes.request(new Request("http://g.test/privacy", { headers: { "x-test-actor": "admin" } }))).status).toBe(200);
    expect(screen.getByText("Consent record: 1 agreed · 0 declined · 0 withdrew later.")).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: "Delete their data" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Delete their data" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.click(confirm);
    expect(await screen.findByText("Their data was deleted and findings were recounted.")).toBeTruthy();
    expect(await handle.db.selectFrom("discovery_interview_sessions").selectAll().execute()).toEqual([]);
  });

  it("asks to show a name, and the person answers in Matrix and can withdraw", async () => {
    await share("jonas");
    await runtime.analysis!.drain();
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
    fireEvent.click(await screen.findByRole("button", { name: /How we pay suppliers/ }));
    fireEvent.click(await screen.findByRole("tab", { name: "Results" }));
    fireEvent.click(await screen.findByRole("button", { name: "Ask to show name" }));
    fireEvent.change(await screen.findByPlaceholderText("To follow up on the approval rule with them"), { target: { value: "To follow up" } });
    fireEvent.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText("Asked 1 person")).toBeTruthy();
    expect(await screen.findByText("Name request: 1 waiting")).toBeTruthy();
    cleanup();

    actor = "member:jonas";
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
    fireEvent.click(await screen.findByRole("button", { name: /How we pay suppliers/ }));
    expect(await screen.findByText("Requests to show your name")).toBeTruthy();
    expect(screen.getByText(/Why: To follow up/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(async () => expect((await handle.db.selectFrom("discovery_name_reveals").select("status").execute())[0]!.status).toBe("declined"));

    fireEvent.click(screen.getByRole("button", { name: "Withdraw my answers" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Withdraw" }));
    expect(await screen.findByText("Withdrawn")).toBeTruthy();
    expect((await handle.db.selectFrom("discovery_consents").select("decision").execute()).map((r) => r.decision)).toContain("withdrawn");
  });
});
