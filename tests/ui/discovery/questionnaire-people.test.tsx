// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DiscoverApp } from "../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, staticGate } from "../../gateway/discovery/helpers.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import { randomBytes } from "node:crypto";

describe("B3: questionnaire people and the integrations settings (78.11, 78.32)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let pid: string;

  const api = async (method: string, path: string, body?: unknown) =>
    (await app.request(new Request(`http://g.test/api/discovery${path}`, { method, headers: { "content-type": "application/json", "x-test-actor": "admin" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))).json();

  function client() {
    return createDiscoveryClient({ baseUrl: "http://g.test", headers: () => ({ "x-test-actor": "admin" }), fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init))) as typeof fetch });
  }

  beforeEach(async () => {
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0, hostKey: hostKeyFromBytes(randomBytes(32)) });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await runtime.programmes!.create("owner_1", { title: "Finance ops", teams: ["Finance", "Operations"], weeks: 6 })).programme.id;
  });
  afterEach(async () => { cleanup(); await runtime.close(); await handle.destroy(); });

  it("invites people to a questionnaire, says nothing was sent without a mailer, and lists them with progress", async () => {
    const created = await api("POST", `/programmes/${pid}/questionnaires`, { templateId: "general-ai-readiness" });
    await api("PUT", `/programmes/${pid}/questionnaires/${created.id}`, { baseRevision: created.revision, draft: created.draft, status: "published" });
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Questionnaires/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Responses" }));
    const people = await screen.findByRole("region", { name: "People" });
    expect(await within(people).findByText(/Nobody invited yet/)).toBeTruthy();
    fireEvent.change(within(people).getByLabelText("Invite by email"), { target: { value: "a@acme.example, b@acme.example" } });
    fireEvent.click(within(people).getByRole("button", { name: /Invite 2/ }));
    await waitFor(() => expect(people.textContent).toContain("2 invited · saved, not sent: delivery is not set up on this computer yet"), { timeout: 5000 });
    await waitFor(() => expect(within(people).getAllByText("Not started", { selector: ".mdisc-pill" })).toHaveLength(2));
    expect((within(people).getByLabelText("Invite by email") as HTMLInputElement).value).toBe("");
  });

  it("shows connectors with Connect, SSO as read-only, and saves the email-code setting", async () => {
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Discovery settings/ }));
    const section = await screen.findByRole("region", { name: "Integrations" });
    expect(within(section).getAllByRole("link", { name: "Connect" })).toHaveLength(4);
    expect(within(section).queryByText("Slack")).toBeNull();
    expect(within(section).getByText(/Not reported yet · Managed in Team settings/)).toBeTruthy();
    expect(within(section).getByText(/Public links still ask everyone for an email code/)).toBeTruthy();
    const toggle = within(section).getByRole("checkbox", { name: "Email codes for outside respondents" }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    await waitFor(async () => expect((await api("GET", "/integrations")).outsideRespondents.emailCodes).toBe(false));
    await waitFor(() => expect((within(section).getByRole("checkbox", { name: "Email codes for outside respondents" }) as HTMLInputElement).checked).toBe(false));
    expect(within(section).getByText("Matrix voice")).toBeTruthy();
  });
});
