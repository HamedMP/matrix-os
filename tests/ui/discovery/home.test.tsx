// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DiscoverApp } from "../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, staticGate } from "../../gateway/discovery/helpers.js";

describe("DiscoverApp against the real gateway routes", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let gate: ReturnType<typeof staticGate>;
  let actor: "admin" | "member";
  /** Paths (by suffix) that answer 500 while set: a flaky host for background reads. */
  let failing: string[] = [];
  /** When set, programme creation waits on it (a slow network). */
  let createGate: Promise<void> | null = null;
  let overviewGate: Promise<void> | null = null;
  let programmeReads: URL[];

  function client() {
    const app = new Hono().route("/api/discovery", runtime.routes);
    return createDiscoveryClient({
      baseUrl: "http://gateway.test",
      headers: () => ({ "x-test-actor": actor }),
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const path = url.pathname;
        if (request.method === "GET" && path.includes("/programmes")) programmeReads.push(url);
        if (path.endsWith("/overview") && overviewGate) await overviewGate;
        if (request.method === "POST" && path.endsWith("/programmes") && createGate) await createGate;
        if (failing.some((suffix) => path.endsWith(suffix))) return new Response(JSON.stringify({ error: "server_error" }), { status: 500, headers: { "content-type": "application/json" } });
        return app.request(request);
      }) as typeof fetch,
    });
  }

  beforeEach(async () => {
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
    actor = "admin";
    failing = [];
    overviewGate = null;
    programmeReads = [];
    handle = await createTestDb();
    gate = staticGate("all");
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "Hamed's computer", gate, resolveActor: headerActor });
  });
  afterEach(async () => {
    cleanup();
    await runtime.close();
    await handle.destroy();
  });

  it("shows first run, creates a programme and lands on home with empty states, never invented numbers", async () => {
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    expect(await screen.findByText("Find the work worth automating")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Plan interviews" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Runs on Hamed's computer/)).toBeTruthy();
    fireEvent.change(within(dialog).getByPlaceholderText("Finance ops discovery"), { target: { value: "Finance ops discovery" } });
    fireEvent.change(within(dialog).getByPlaceholderText("Finance, Operations, Sales"), { target: { value: "Finance, Operations" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create programme" }));

    expect(await screen.findByRole("heading", { name: "Finance ops discovery" })).toBeTruthy();
    // "Plan interviews" lands on the programme's interviews.
    expect(await screen.findByText("No interviews yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Programmes/ }));
    expect(screen.getByText(/Week 1 of 6 · 2 teams · Runs on Hamed's computer/)).toBeTruthy();
    const stats = await screen.findAllByRole("button", { name: /Open the list/ });
    expect(stats).toHaveLength(5);
    expect(screen.getAllByText("Nothing yet")).toHaveLength(5);
    expect(screen.getAllByLabelText("Nobody invited yet")).toHaveLength(2);
    expect(screen.queryByText(/0%|100%/)).toBeNull();
    expect(screen.getByText("No ideas yet")).toBeTruthy();
    for (const name of ["Tully", "Ledger", "Quill"]) expect(screen.getByText(name)).toBeTruthy();
  });

  it("follows a stat link to the filtered view's 78.35 empty state", async () => {
    await runtime.programmes!.create("owner_1", { title: "Ops", teams: ["Ops"], weeks: 4 });
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews: 0/ }));
    expect(await screen.findByText("No interviews yet")).toBeTruthy();
    expect(screen.getByText("Plan one and Tully will run it with each person.")).toBeTruthy();
  });

  it("does not offer programme creation to a member", async () => {
    actor = "member";
    await runtime.programmes!.create("owner_1", { title: "Private planning", teams: ["Ops"], weeks: 4 });
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    expect(await screen.findByText("No discovery programmes yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Plan interviews" })).toBeNull();
    expect(programmeReads).toEqual([]);
  });

  it("is absent behind the flags: the window says Discover is off", async () => {
    gate.set([]);
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    expect(await screen.findByText("Discover is off on this computer")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Discovery" })).toBeNull();
  });

  it("refreshes home from the event stream after another surface changes the programme", async () => {
    const { programme } = await runtime.programmes!.create("owner_1", { title: "Before", teams: ["Ops"], weeks: 4 });
    render(<DiscoverApp client={client()} pollMs={50} />);
    expect(await screen.findByRole("heading", { name: "Before" })).toBeTruthy();
    await runtime.programmes!.update(programme.id, { baseRevision: 1, title: "After" });
    await waitFor(() => expect(screen.getByRole("heading", { name: "After" })).toBeTruthy(), { timeout: 6000 });
  });

  it("opens Home from one latest-cursor read and waits for the overview before polling", async () => {
    const { programme } = await runtime.programmes!.create("owner_1", { title: "Ops", teams: ["Ops"], weeks: 4 });
    const overview = Promise.withResolvers<void>();
    overviewGate = overview.promise;
    const eventOffsets = () => programmeReads.filter((url) => url.pathname.endsWith("/events")).map((url) => url.searchParams.get("after"));
    try {
      render(<DiscoverApp client={client()} pollMs={30} />);
      await waitFor(() => expect(programmeReads.some((url) => url.pathname.endsWith("/overview"))).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(eventOffsets()).toEqual(["latest"]);
      await runtime.programmes!.update(programme.id, { baseRevision: 1, title: "Updated during open" });
      overview.resolve();
      expect(await screen.findByRole("heading", { name: "Updated during open" })).toBeTruthy();
      await waitFor(() => expect(eventOffsets().slice(0, 3)).toEqual(["latest", "1", "2"]));
    } finally {
      overview.resolve();
    }
  });

  it("keeps the workspace mounted when background reads fail, then recovers home without new events", async () => {
    const { programme } = await runtime.programmes!.create("owner_1", { title: "Before", teams: ["Ops"], weeks: 4 });
    render(<DiscoverApp client={client()} pollMs={50} />);
    expect(await screen.findByRole("heading", { name: "Before" })).toBeTruthy();
    failing = ["/status", "/programmes", "/overview"];
    await runtime.programmes!.update(programme.id, { baseRevision: 1, title: "After" });
    expect(await screen.findByText(/Offline · showing the last saved view/, {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Before" })).toBeTruthy();
    expect(screen.queryByText("Discover could not load")).toBeNull();
    failing = [];
    await waitFor(() => expect(screen.getByRole("heading", { name: "After" })).toBeTruthy(), { timeout: 3000 });
    await waitFor(() => expect(screen.queryByText(/Offline · showing the last saved view/)).toBeNull(), { timeout: 3000 });
  });

  it("shows a programme created in another window while on the first-run screen", async () => {
    render(<DiscoverApp client={client()} pollMs={50} />);
    expect(await screen.findByRole("heading", { name: "Find the work worth automating" })).toBeTruthy();
    await runtime.programmes!.create("owner_1", { title: "Made elsewhere", teams: ["Ops"], weeks: 4 });
    expect(await screen.findByRole("heading", { name: "Made elsewhere" }, { timeout: 6000 })).toBeTruthy();
  });

  it("lists a programme created in another window while another programme is selected", async () => {
    await runtime.programmes!.create("owner_1", { title: "First", teams: ["Ops"], weeks: 4 });
    render(<DiscoverApp client={client()} pollMs={50} />);
    expect(await screen.findByRole("heading", { name: "First" })).toBeTruthy();
    await runtime.programmes!.create("owner_1", { title: "Second", teams: ["Ops"], weeks: 4 });
    await waitFor(() => expect(screen.getAllByText("Second").length).toBeGreaterThan(0), { timeout: 6000 });
  });

  it("keeps the create dialog until a slow create finishes, so it cannot close a newer form", async () => {
    let release!: () => void;
    createGate = new Promise<void>((r) => { release = r; });
    try {
      render(<DiscoverApp client={client()} pollMs={60_000} />);
      fireEvent.click(await screen.findByRole("button", { name: "Plan interviews" }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(within(dialog).getByPlaceholderText("Finance ops discovery"), { target: { value: "Slow programme" } });
      fireEvent.change(within(dialog).getByPlaceholderText("Finance, Operations, Sales"), { target: { value: "Finance" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Create programme" }));
      expect(await within(dialog).findByRole("button", { name: "Creating…" })).toBeTruthy();
      expect((within(dialog).getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(screen.getByRole("dialog")).toBeTruthy();
      release();
      expect(await screen.findByRole("heading", { name: "Slow programme" })).toBeTruthy();
    } finally {
      createGate = null;
    }
  });
});
