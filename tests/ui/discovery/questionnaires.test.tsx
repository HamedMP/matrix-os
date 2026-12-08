// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DiscoverApp } from "../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, staticGate } from "../../gateway/discovery/helpers.js";

describe("Questionnaires: template, builder, preview, answer, responses (78.9–78.11)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let writes: string[];
  let actor: string;

  function client() {
    const app = new Hono().route("/api/discovery", runtime.routes);
    return createDiscoveryClient({ baseUrl: "http://g.test", headers: () => ({ "x-test-actor": actor }), fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.method !== "GET") writes.push(`${request.method} ${new URL(request.url).pathname}`);
      return app.request(request);
    }) as typeof fetch });
  }

  beforeEach(async () => {
    writes = [];
    actor = "admin";
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0 });
    await runtime.programmes!.create("owner_1", { title: "Finance ops", teams: ["Finance"], weeks: 6 });
  });
  afterEach(async () => { cleanup(); await runtime.close(); await handle.destroy(); });

  it("builds from a template, previews without writing, publishes, and a member's answers show up as aggregates", async () => {
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Questionnaires/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Send invites" }));
    expect(await screen.findByText("Month-End Close Discovery")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Use this template" })).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Start blank" }));

    fireEvent.change(await screen.findByLabelText("Question type"), { target: { value: "scale" } });
    fireEvent.click(screen.getByRole("button", { name: "Add question" }));
    fireEvent.change(screen.getByLabelText("Question 1 text"), { target: { value: "How painful is close?" } });
    fireEvent.change(screen.getAllByRole("textbox")[0]!, { target: { value: "Close pulse" } });

    const before = writes.length;
    fireEvent.click(screen.getByRole("button", { name: /Preview/ }));
    expect(await screen.findByText("Preview. This is what people see. Nothing you enter is saved.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "4" }));
    expect(writes.length).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Publish" })).toBeNull());
    cleanup();

    actor = "member:maya";
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Questionnaires/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Answer" }));
    fireEvent.click(await screen.findByRole("radio", { name: "4" }));
    fireEvent.click(screen.getByRole("button", { name: "Send answers" }));
    expect(await screen.findByText(/Sent\. Thank you\./)).toBeTruthy();
    cleanup();

    actor = "admin";
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Questionnaires/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Responses" }));
    expect(await screen.findByText("1 done · 0 open")).toBeTruthy();
    expect(screen.getByText(/1: 0 · 2: 0 · 3: 0 · 4: 1 · 5: 0 · mean 4/)).toBeTruthy();
    // The organiser sees who answered and how far they got, never what they answered (R16).
    const people = await screen.findByRole("region", { name: "People" });
    await waitFor(() => expect(within(people).getByText("Done", { selector: ".mdisc-pill" })).toBeTruthy());
    expect(within(people).getByText(/1 of \d+ answered/)).toBeTruthy();
  });
});
