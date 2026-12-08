// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInterviewDraft } from "../../../packages/contracts/src/discovery/interview.js";
import { DiscoverApp } from "../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { InviteManager } from "../../../packages/ui/src/discovery/interviews/InviteManager.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, staticGate } from "../../gateway/discovery/helpers.js";

describe("Interviews: plan, publish and invite (78.2, 78.3)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let sent: string[];

  let inviteRequests: number;
  let pid: string;
  let failInvites: boolean;
  let loseReminders: boolean;
  /** When set, publish requests wait on it (a slow network). */
  let publishGate: Promise<void> | null = null;
  function client() {
    const app = new Hono().route("/api/discovery", runtime.routes);
    return createDiscoveryClient({
      baseUrl: "http://gateway.test",
      headers: () => ({ "x-test-actor": "admin" }),
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        if (request.method === "POST" && new URL(request.url).pathname.endsWith("/publish") && publishGate) await publishGate;
        if (request.method === "POST" && new URL(request.url).pathname.endsWith("/invitations")) {
          inviteRequests += 1;
          if (failInvites) return new Response(JSON.stringify({ error: "server_error" }), { status: 500, headers: { "content-type": "application/json" } });
        }
        return app.request(request);
      }) as typeof fetch,
    });
  }

  async function publishedInterview() {
    const draft = { ...defaultInterviewDraft(["Finance"]), title: "How we pay suppliers", goals: ["Map it"], topics: [{ id: "receiving", title: "Receiving", required: true, questions: [] }] };
    await runtime.interviews!.publish(pid, (await runtime.interviews!.create(pid, "owner_1", draft)).id, 1);
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
    fireEvent.click(await screen.findByRole("button", { name: /How we pay suppliers/ }));
    return screen.findByLabelText("Email addresses");
  }

  beforeEach(async () => {
    sent = [];
    inviteRequests = 0;
    failInvites = false;
    loseReminders = false;
    handle = await createTestDb();
    runtime = await startDiscovery({
      kysely: handle.db, ownerId: "owner_1", hostLabel: "this computer", gate: staticGate("all"), resolveActor: headerActor,
      hostKey: hostKeyFromBytes(randomBytes(32)), mailer: { sendInvite: async ({ to, reminder }) => {
        if (reminder && loseReminders) throw new Error("Delivery acknowledgement was lost");
        sent.push(to);
      } },
    });
    pid = (await runtime.programmes!.create("owner_1", { title: "Finance ops discovery", teams: ["Finance", "Operations"], weeks: 6 })).programme.id;
  });
  afterEach(async () => {
    cleanup();
    await runtime.close();
    await handle.destroy();
  });

  it("reports when a reminder's delivery could not be confirmed", async () => {
    const draft = { ...defaultInterviewDraft(["Finance"]), title: "Invoices", goals: ["Map invoices"], topics: [{ id: "t", title: "Invoices", required: true, questions: ["Where does it arrive?"] }] };
    const created = await runtime.interviews!.create(pid, "owner_1", draft);
    const interview = await runtime.interviews!.publish(pid, created.id, created.revision);
    await runtime.interviews!.invite(pid, interview.id, { people: [{ kind: "external", email: "invited@example.com", roleLabel: "", teamLabel: "Finance" }] });
    await handle.db.updateTable("discovery_invitations").set({ invited_at: new Date(Date.now() - 2 * 86_400_000) }).where("interview_id", "=", interview.id).execute();
    loseReminders = true;

    render(<InviteManager client={client()} programmeId={pid} interview={interview} teams={["Finance"]} now={Date.now} />);
    fireEvent.click(await screen.findByRole("button", { name: "Remind 1 person" }));
    expect(await screen.findByText("Delivery could not be confirmed for 1 person.")).toBeTruthy();
    expect(sent).toEqual(["invited@example.com"]);
  });

  it("plans an interview with N, publishes it, invites two people and shows their status by name only", async () => {
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
    const empty = await screen.findByText("No interviews yet");
    fireEvent.keyDown(document.body, { key: "n" });
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    fireEvent.keyDown(empty, { key: "n" });

    const publish = await screen.findByRole("button", { name: "Publish" });
    expect((publish as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText("How we pay suppliers"), { target: { value: "How we pay suppliers" } });
    fireEvent.change(screen.getByLabelText("New goal"), { target: { value: "Map every step from invoice received to paid" } });
    fireEvent.click(screen.getByRole("button", { name: "Add goal" }));
    fireEvent.change(screen.getByLabelText("New topic"), { target: { value: "Receiving invoices" } });
    fireEvent.click(screen.getByRole("button", { name: "Add topic" }));
    expect(screen.getByRole("switch", { name: /Employee reviews the transcript/ })).toHaveProperty("disabled", true);
    await waitFor(() => expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    expect(await screen.findByText(/Published · 15 min · Tully/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Email addresses"), { target: { value: "jonas.berg@acme.example, MAYA.lind@acme.example jonas.berg@acme.example" } });
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "Accounts payable" } });
    fireEvent.click(screen.getByRole("button", { name: "Send 2 invites" }));

    expect(await screen.findByText("2 invited")).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText("Invited", { selector: ".mdisc-pill" })).toHaveLength(2));
    expect(screen.getByText("jonas.berg")).toBeTruthy();
    expect(screen.getAllByText("Accounts payable · Finance")).toHaveLength(2);
    expect(sent.sort()).toEqual(["jonas.berg@acme.example", "maya.lind@acme.example"]);
    // Nobody is eligible for a reminder in the first 24 h, so no Remind button is offered.
    expect(screen.queryByRole("button", { name: /^Remind/ })).toBeNull();
  });

  it("keeps the addresses when sending fails, and sends long lists in request-sized parts", async () => {
    const field = await publishedInterview();
    failInvites = true;
    fireEvent.change(field, { target: { value: "a@acme.example, b@acme.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Send 2 invites" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((screen.getByLabelText("Email addresses") as HTMLTextAreaElement).value).toBe("a@acme.example, b@acme.example");

    failInvites = false;
    inviteRequests = 0;
    const many = Array.from({ length: 101 }, (_, i) => `p${i}@acme.example`).join(", ");
    fireEvent.change(screen.getByLabelText("Email addresses"), { target: { value: many } });
    fireEvent.click(screen.getByRole("button", { name: "Send 101 invites" }));
    expect(await screen.findByText("101 invited")).toBeTruthy();
    expect(inviteRequests).toBe(2);
    expect((screen.getByLabelText("Email addresses") as HTMLTextAreaElement).value).toBe("");
  });

  it("offers no Edit on an archived interview", async () => {
    const draft = { ...defaultInterviewDraft(["Finance"]), title: "Old process", goals: ["Map it"], topics: [{ id: "receiving", title: "Receiving", required: true, questions: [] }] };
    const created = await runtime.interviews!.create(pid, "owner_1", draft);
    const published = await runtime.interviews!.publish(pid, created.id, 1);
    await runtime.interviews!.archive(pid, created.id, published.revision);
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Old process/ }));
    await screen.findByRole("button", { name: "Interviews" });
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("keeps a newer draft open when an earlier publish settles after its wizard closed", async () => {
    const draft = { ...defaultInterviewDraft(["Finance"]), title: "Slow publish", goals: ["Map it"], topics: [{ id: "receiving", title: "Receiving", required: true, questions: [] }] };
    await runtime.interviews!.create(pid, "owner_1", draft);
    let release!: () => void;
    publishGate = new Promise<void>((r) => { release = r; });
    try {
      render(<DiscoverApp client={client()} pollMs={60_000} />);
      fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
      fireEvent.click(await screen.findByRole("button", { name: /Slow publish/ }));
      fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
      expect(await screen.findByRole("button", { name: "Publishing…" })).toBeTruthy();
      expect((screen.getByRole("button", { name: "Close" }) as HTMLButtonElement).disabled).toBe(true);
      // Leave through the sidebar instead, then start a new draft.
      const nav = screen.getByRole("navigation", { name: "Discovery" });
      fireEvent.click(within(nav).getByRole("button", { name: /^Programmes/ }));
      fireEvent.click(within(nav).getByRole("button", { name: /^Interviews/ }));
      fireEvent.click(await screen.findByRole("button", { name: /New interview/ }));
      expect(await screen.findByText("New interview", { selector: "strong" })).toBeTruthy();
      release();
      await waitFor(async () => expect((await runtime.interviews!.list(pid))[0]!.status).toBe("published"));
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.getByText("New interview", { selector: "strong" })).toBeTruthy();
    } finally {
      publishGate = null;
    }
  });

  it("says invitations were saved but not sent when this computer has no mailer", async () => {
    await runtime.close();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "this computer", gate: staticGate("all"), resolveActor: headerActor, hostKey: hostKeyFromBytes(randomBytes(32)) });
    const field = await publishedInterview();
    fireEvent.change(field, { target: { value: "a@acme.example, b@acme.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Send 2 invites" }));
    expect(await screen.findByText("2 invited · saved, not sent: delivery is not set up on this computer yet")).toBeTruthy();
  });

  it("does not fire N while typing in a field", async () => {
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
    await screen.findByText("No interviews yet");
    const field = document.createElement("input");
    document.body.appendChild(field);
    fireEvent.keyDown(field, { key: "n" });
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    field.remove();
  });

  it("keeps my edits visible on a save conflict and lets me keep them", async () => {
    const programme = (await runtime.programmes!.list(undefined, 10)).items[0]!;
    const created = await runtime.interviews!.create(programme.id, "owner_1", { ...(await import("../../../packages/contracts/src/discovery/interview.js")).defaultInterviewDraft(programme.teams), title: "Original" });
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Original/ }));
    await runtime.interviews!.update(programme.id, created.id, 1, { ...created.draft, title: "Theirs" });
    fireEvent.change(screen.getByPlaceholderText("How we pay suppliers"), { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    const banner = await screen.findByRole("alert");
    expect(within(banner).getByText(/Your version is still here/)).toBeTruthy();
    expect((screen.getByPlaceholderText("How we pay suppliers") as HTMLInputElement).value).toBe("Mine");
    fireEvent.click(within(banner).getByRole("button", { name: "Keep mine" }));
    await waitFor(async () => expect((await runtime.interviews!.get(programme.id, created.id)).draft.title).toBe("Mine"));
  });
});
