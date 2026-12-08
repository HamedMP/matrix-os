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

describe("Start my own interview: consent, text answers, review and share (78.4–78.6)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let actor: string;
  let ids: { pid: string; iid: string };

  function client() {
    const app = new Hono().route("/api/discovery", runtime.routes);
    return createDiscoveryClient({
      baseUrl: "http://gateway.test",
      headers: () => ({ "x-test-actor": actor }),
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init))) as typeof fetch,
    });
  }

  beforeEach(async () => {
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
    actor = "admin";
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "this computer", gate: staticGate("all"), resolveActor: headerActor });
    const { programme } = await runtime.programmes!.create("owner_1", { title: "Finance ops discovery", teams: ["Finance"], weeks: 6 });
    const draft = { ...defaultInterviewDraft(["Finance"]), title: "How we pay suppliers", goals: ["Map it"], topics: [{ id: "receiving", title: "Receiving invoices", required: true, questions: ["Where does an invoice arrive first?", "Who checks it?"] }] };
    const created = await runtime.interviews!.create(programme.id, "owner_1", draft);
    await runtime.interviews!.publish(programme.id, created.id, 1);
    ids = { pid: programme.id, iid: created.id };
  });
  afterEach(async () => { cleanup(); await runtime.close(); await handle.destroy(); });

  async function openInterview() {
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
    fireEvent.click(await screen.findByRole("button", { name: /How we pay suppliers/ }));
  }

  it("shows the new consent card when the organiser changed it while the person was reading", async () => {
    await openInterview();
    fireEvent.click(await screen.findByRole("button", { name: "Start my own interview" }));
    await screen.findByText(/Nothing is shared until you review the transcript/);
    const current = await runtime.interviews!.get(ids.pid, ids.iid);
    await runtime.interviews!.update(ids.pid, ids.iid, current.revision, { ...current.draft, interviewer: { ...current.draft.interviewer, maxMinutes: 30 } });
    fireEvent.click(screen.getByRole("button", { name: "Answer in writing" }));
    expect(await screen.findByText("The consent card changed while you were reading. Please read it again before you start.")).toBeTruthy();
    expect(await handle.db.selectFrom("discovery_interview_sessions").selectAll().execute()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Answer in writing" }));
    expect(await screen.findByRole("heading", { name: "Where does an invoice arrive first?" })).toBeTruthy();
  });

  it("tells an uninvited member they need an invitation, and records nothing", async () => {
    actor = "member:stranger";
    await openInterview();
    fireEvent.click(await screen.findByRole("button", { name: "Answer in writing" }));
    expect(await screen.findByText("You are not invited to this interview. Ask the organiser for an invitation.")).toBeTruthy();
    expect(await handle.db.selectFrom("discovery_interview_sessions").selectAll().execute()).toEqual([]);
  });

  it("takes the admin through consent, answers, an edit and Share, then shows Done on the invite tab", async () => {
    await openInterview();
    fireEvent.click(await screen.findByRole("button", { name: "Start my own interview" }));
    expect(await screen.findByText(/Nothing is shared until you review the transcript/)).toBeTruthy();
    expect(screen.getByText("Voice is not available right now. You can answer in writing.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Answer in writing" }));

    expect(await screen.findByRole("heading", { name: "Where does an invoice arrive first?" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: "By email" } });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(await screen.findByRole("heading", { name: "Who checks it?" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: "The AP clerk" } });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));

    expect(await screen.findByText("Check your transcript")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Edit this line" })[0]!);
    fireEvent.change(screen.getByLabelText("Edit your answer"), { target: { value: "By email to the AP inbox" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("By email to the AP inbox")).toBeTruthy();
    expect(screen.getByText("Edited")).toBeTruthy();
    expect(screen.getByText(/Off means findings show only “a participant”/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Share transcript" }));

    expect(await screen.findByText("Shared. Thank you.")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Invite" }));
    await waitFor(() => expect(screen.getByText("Done", { selector: ".mdisc-pill" })).toBeTruthy());
  });

  it("lets a member say Not now: nothing is recorded, and they can still answer in writing", async () => {
    await runtime.interviews!.invite(ids.pid, ids.iid, { people: [{ kind: "member", actorId: "maya", displayName: "Maya", roleLabel: "", teamLabel: "" }], message: "", dueAt: null });
    actor = "member:maya";
    await openInterview();
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(await screen.findByText("No problem")).toBeTruthy();
    expect(await handle.db.selectFrom("discovery_interview_sessions").selectAll().execute()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Answer in writing instead" }));
    expect(await screen.findByRole("heading", { name: "Where does an invoice arrive first?" })).toBeTruthy();
  });

  it("deletes everything only after typing DELETE", async () => {
    await openInterview();
    fireEvent.click(await screen.findByRole("button", { name: "Start my own interview" }));
    fireEvent.click(await screen.findByRole("button", { name: "Answer in writing" }));
    fireEvent.click(await screen.findByRole("button", { name: /End interview/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Delete everything/ }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Delete everything" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    expect(await screen.findByRole("button", { name: "Answer in writing" })).toBeTruthy();
    expect(await handle.db.selectFrom("discovery_transcript_segments").selectAll().execute()).toEqual([]);
  });
});
