// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DiscoverApp } from "../../../packages/ui/src/discovery/DiscoverApp.js";
import { DiscoverTabNavigation, DiscoverTeamSlot } from "../../../packages/ui/src/discovery/DiscoverTeamNavigation.js";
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
  const pendingRequests = new Set<Promise<Response>>();

  function client() {
    const app = new Hono().route("/api/discovery", runtime.routes);
    return createDiscoveryClient({
      baseUrl: "http://gateway.test",
      headers: () => ({ "x-test-actor": actor }),
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        if (failing.some((suffix) => path.endsWith(suffix))) return new Response(JSON.stringify({ error: "server_error" }), { status: 500, headers: { "content-type": "application/json" } });
        const response = Promise.resolve(app.request(request));
        pendingRequests.add(response);
        try {
          return await response;
        } finally {
          pendingRequests.delete(response);
        }
      }) as typeof fetch,
    });
  }

  beforeEach(async () => {
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
    actor = "admin";
    failing = [];
    handle = await createTestDb();
    gate = staticGate("all");
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "Hamed's computer", gate, resolveActor: headerActor });
  });
  afterEach(async () => {
    cleanup();
    // Aborting a renderer request does not interrupt an in-process Hono handler.
    // Drain those handlers before destroying the PGlite connection they use.
    await Promise.allSettled(pendingRequests);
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
    fireEvent.click(within(dialog).getByRole("button", { name: "Create program" }));

    expect(await screen.findByRole("heading", { name: "Finance ops discovery" })).toBeTruthy();
    // "Plan interviews" lands on the programme's interviews.
    expect(await screen.findByText("No interviews yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Programs/ }));
    expect(screen.getByText(/Week 1 of 6 · 2 teams · Runs on Hamed's computer/)).toBeTruthy();
    const stats = await screen.findAllByRole("button", { name: /Open the list/ });
    expect(stats).toHaveLength(5);
    expect(screen.getAllByText("Nothing yet")).toHaveLength(5);
    expect(screen.getAllByLabelText("Nobody invited yet")).toHaveLength(2);
    expect(screen.queryByText(/0%|100%/)).toBeNull();
    expect(screen.getByText("No ideas yet")).toBeTruthy();
    for (const name of ["Tully", "Ledger", "Quill"]) expect(screen.getByText(name)).toBeTruthy();
  });

  it("follows a stat link to its filtered list, then clears the filter to the 78.35 empty state", async () => {
    await runtime.programmes!.create("owner_1", { title: "Ops", teams: ["Ops"], weeks: 4 });
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews: 0/ }));
    const filtered = await screen.findByRole("region", { name: "Filtered invitations" });
    expect(within(filtered).getByText("Done")).toBeTruthy();
    expect(await within(filtered).findByText("Nobody matches this filter yet.")).toBeTruthy();
    fireEvent.click(within(filtered).getByRole("button", { name: "Clear filter" }));
    expect(await screen.findByText("No interviews yet")).toBeTruthy();
    expect(screen.getByText("Plan one and Tully will run it with each person.")).toBeTruthy();
  });

  it("offers only first-run paths with a destination, and lands on each after creating the program", async () => {
    const create = async (path: string, landing: string) => {
      fireEvent.click(screen.getByRole("button", { name: path }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(within(dialog).getByPlaceholderText("Finance ops discovery"), { target: { value: `Program for ${path}` } });
      fireEvent.change(within(dialog).getByPlaceholderText("Finance, Operations, Sales"), { target: { value: "Finance" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Create program" }));
      expect(await screen.findByText(landing)).toBeTruthy();
    };
    // Web: capture needs Matrix Desktop (no button), and import is not built yet (no link).
    const web = render(<DiscoverApp client={client()} pollMs={60_000} />);
    expect(await screen.findByText("Find the work worth automating")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Request a capture" })).toBeNull();
    expect(screen.getByText("Open Matrix Desktop to do this.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Import them/ })).toBeNull();
    await create("Start from a template", "No answers yet");
    web.unmount();
    await runtime.close();
    await handle.destroy();
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "Hamed's computer", gate, resolveActor: headerActor });
    // Electron Desktop records captures: the capture path lands on Captures.
    render(<DiscoverApp client={client()} captureAvailable pollMs={60_000} />);
    expect(await screen.findByText("Find the work worth automating")).toBeTruthy();
    await create("Request a capture", "Nothing captured");
  });

  it("keeps programme controls in the Studio pane when the Team rail owns navigation", async () => {
    await runtime.programmes!.create("owner_1", { title: "Ops", teams: ["Ops"], weeks: 4 });
    await runtime.programmes!.create("owner_1", { title: "Finance", teams: ["Finance"], weeks: 4 });
    const discoveryClient = client();
    const { container, rerender } = render(<DiscoverApp client={discoveryClient} studio hideNav pollMs={60_000} />);

    const picker = await screen.findByRole("combobox", { name: "Program" });
    expect(picker.textContent).toMatch(/Ops|Finance/);
    expect(container.querySelector(".mdisc-root.mdisc-studio")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Discovery" })).toBeNull();
    rerender(<DiscoverApp client={discoveryClient} studio hideNav initialView="settings" pollMs={60_000} />);
    fireEvent.click(screen.getByRole("button", { name: "New program" }));
    expect((await screen.findByRole("dialog")).classList.contains("st-dialog-host")).toBe(true);
  });

  it("opens the report and interview wizard from the Studio Home header", async () => {
    await runtime.programmes!.create("owner_1", { title: "Finance ops discovery", teams: ["Finance"], weeks: 4 });
    render(<DiscoverApp client={client()} studio pollMs={60_000} />);

    expect(await screen.findByRole("heading", { name: "Finance ops discovery" })).toBeTruthy();
    // An idle rabbit says its role once; the Idle pill carries the state (copy pass, row 1).
    const rabbits = await screen.findByRole("region", { name: "Rabbits on this program" });
    expect(within(rabbits).getByText("Interviewer", { exact: true })).toBeTruthy();
    expect(within(rabbits).queryByText(/waiting for work/)).toBeNull();
    // "SOPs" is explained where Home first uses it (copy pass, row 5).
    expect(within(screen.getByRole("table")).getByTitle("Standard operating procedures").textContent).toBe("SOPs");
    // Figma 78.1 copy (resolved by the copy pass): the coverage card has no subtitle, the nav is
    // "Discover" with "Programs" and "Settings", and the opportunities link says "Open grid".
    const coverage = screen.getByRole("region", { name: "Coverage by team" });
    expect(within(coverage).queryByText(/interviews · captures/)).toBeNull();
    const nav = screen.getByRole("navigation", { name: "Discovery" });
    expect(within(nav).getByText("Discover", { exact: true })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: /^Programs/ })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: /^Settings/ })).toBeTruthy();
    const header = screen.getByRole("heading", { name: "Finance ops discovery" }).closest("header")!;
    expect(within(header).queryByRole("button", { name: "New program" })).toBeNull();
    fireEvent.click(within(header).getByRole("button", { name: "Share report" }));
    expect(screen.getByRole("tab", { name: "Report", selected: true })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Report", selected: true }));
    expect(await screen.findByRole("button", { name: "Create report v1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Programs/ }));
    fireEvent.click(within(header).getByRole("button", { name: "New interview" }));
    expect(screen.getByRole("list", { name: "Steps" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Title" }));
    expect(screen.getByRole("button", { name: "Publish" })).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Draft title" } });
    fireEvent.click(screen.getByRole("button", { name: /^Interviews/ }));
    expect((screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("Draft title");
  });

  it("offers the same Home actions in the Web Desktop and Canvas window", async () => {
    await runtime.programmes!.create("owner_1", { title: "Finance ops discovery", teams: ["Finance"], weeks: 4 });
    const { container } = render(<DiscoverApp client={client()} pollMs={60_000} />);
    const header = (await screen.findByRole("heading", { name: "Finance ops discovery" })).closest("header")!;
    // Both Web window hosts scroll the header and Home content in the same viewport.
    expect(container.querySelector(".mdisc-frame > .mdisc-root > .mdisc-main > .mdisc-scroll > header.mdisc-header")).toBe(header);
    expect(within(header).getByRole("button", { name: "New program" })).toBeTruthy();
    // The shared Button component, not Discover-local button styling.
    for (const name of ["Share report", "New interview", "New program"]) {
      expect(within(header).getByRole("button", { name }).classList.contains("matrix-btn")).toBe(true);
    }
    fireEvent.click(within(header).getByRole("button", { name: "Share report" }));
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Report", selected: true }));
    fireEvent.click(screen.getByRole("button", { name: /^Programs/ }));
    fireEvent.click(within(header).getByRole("button", { name: "New interview" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Title" }));
  });

  it("shows no computer-wide counts in another organization's Team launcher", () => {
    // `/status` counts every programme on the computer; until the organization's Discover host
    // can scope them, the launcher must not show one organization's totals under another.
    render(<DiscoverTeamSlot organizationId="org_B" onOpen={() => undefined} />);
    const launcher = screen.getByRole("navigation", { name: "Discovery" });
    expect(launcher.querySelector(".mdisc-nav-count")).toBeNull();
    expect(within(launcher).queryAllByRole("button").some((row) => row.getAttribute("aria-current"))).toBe(false);
  });

  it("marks the Team rail row for the view the Studio Discover tab shows", async () => {
    await runtime.programmes!.create("owner_1", { title: "Finance ops discovery", teams: ["Finance"], weeks: 4 });
    const discoveryClient = client();
    const { container, rerender } = render(<>
      <div data-testid="team"><DiscoverTeamSlot organizationId="org_A" onOpen={() => undefined} /></div>
      <DiscoverTabNavigation organizationId="org_A"><DiscoverApp client={discoveryClient} studio pollMs={60_000} /></DiscoverTabNavigation>
    </>);
    const header = (await screen.findByRole("heading", { name: "Finance ops discovery" })).closest("header")!;
    const rail = within(screen.getByTestId("team")).getByRole("navigation", { name: "Discovery" });
    expect(screen.getAllByRole("navigation", { name: "Discovery" })).toHaveLength(1);
    expect(container.querySelector(".mdisc-team-slot .mdisc-nav")).toBe(rail);
    // Team rows take the Studio rail styling and palette whether the tab's nav is portaled in or not.
    expect(rail.closest(".mdisc-rail-nav")).toBeTruthy();
    // `/status` counts the whole computer, so the organization's Team rail shows none.
    expect(rail.querySelector(".mdisc-nav-count")).toBeNull();
    expect(within(rail).getByRole("button", { name: /^Programs/ }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(within(header).getByRole("button", { name: "Share report" }));
    await waitFor(() => expect(within(rail).getByRole("button", { name: /^Adoption/ }).getAttribute("aria-current")).toBe("page"));
    expect(within(rail).getByRole("button", { name: /^Programs/ }).getAttribute("aria-current")).toBeNull();
    // Switching to another tab (Chat) makes this one inactive: Team shows no current row.
    rerender(<>
      <div data-testid="team"><DiscoverTeamSlot organizationId="org_A" onOpen={() => undefined} /></div>
      <DiscoverTabNavigation organizationId={null}><DiscoverApp client={discoveryClient} studio pollMs={60_000} /></DiscoverTabNavigation>
    </>);
    const team = within(screen.getByTestId("team")).getByRole("navigation", { name: "Discovery" });
    expect(within(team).queryAllByRole("button").some((row) => row.getAttribute("aria-current"))).toBe(false);
    cleanup();
    render(<DiscoverTeamSlot organizationId="org_A" onOpen={() => undefined} />);
    const launcher = screen.getByRole("navigation", { name: "Discovery" });
    expect(launcher.closest(".mdisc-rail-nav")).toBeTruthy();
    expect(within(launcher).queryAllByRole("button").some((row) => row.getAttribute("aria-current"))).toBe(false);
  });

  it("does not offer programme creation to a member", async () => {
    actor = "member";
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    expect(await screen.findByText("No discovery programs yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Plan interviews" })).toBeNull();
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
});
