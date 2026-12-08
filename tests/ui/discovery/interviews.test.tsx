// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DiscoverApp } from "../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, staticGate } from "../../gateway/discovery/helpers.js";

describe("Interviews: plan, publish and invite (78.2, 78.3)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let sent: string[];

  function client() {
    const app = new Hono().route("/api/discovery", runtime.routes);
    return createDiscoveryClient({
      baseUrl: "http://gateway.test",
      headers: () => ({ "x-test-actor": "admin" }),
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init))) as typeof fetch,
    });
  }

  beforeEach(async () => {
    sent = [];
    handle = await createTestDb();
    runtime = await startDiscovery({
      kysely: handle.db, ownerId: "owner_1", hostLabel: "this computer", gate: staticGate("all"), resolveActor: headerActor,
      hostKey: hostKeyFromBytes(randomBytes(32)), mailer: { sendInvite: async ({ to }) => { sent.push(to); } },
    });
    await runtime.programmes!.create("owner_1", { title: "Finance ops discovery", teams: ["Finance", "Operations"], weeks: 6 });
  });
  afterEach(async () => {
    cleanup();
    await runtime.close();
    await handle.destroy();
  });

  it("plans an interview with N, publishes it, invites two people and shows their status by name only", async () => {
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
    expect(await screen.findByText("No interviews yet")).toBeTruthy();
    fireEvent.keyDown(window, { key: "n" });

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
