// @vitest-environment node
import React from "react";
import { JSDOM } from "jsdom";
import { act, cleanup, fireEvent, render, within, waitFor } from "@testing-library/react";
import { Hono } from "hono";
import { sql } from "kysely";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import { createAppOsDispatch } from "../../../packages/gateway/src/app-os/dispatch.js";
import { createAppOsOwnerResolver } from "../../../packages/gateway/src/app-os/owner.js";
import { createOrganizationPrecondition } from "../../../packages/gateway/src/collaboration/organization-precondition.js";
import { createGatewayHostFeatureGate } from "../../../packages/gateway/src/public-api/feature-gate.js";
import { createOperationHandlerLookup } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { createPublicApiRoutes } from "../../../packages/gateway/src/public-api/routes.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { registerTeamStudioWith, teamTabRef } from "../../../packages/ui/src/team/studio-registration.js";
import { tabSurfaces } from "../../../packages/ui/src/studio/registry/registries.js";
import { createTeamClient } from "../../../packages/ui/src/team/team-client.js";
import { createRabbitHarness, OWNER } from "../../gateway/rabbits/support.js";

const alpha = "org_alpha";
const beta = "org_bravo";
const slot = "records";
const member = "user_fixture_member";
const currentMemberships = new Set([alpha, beta]);
let actor = member;
let dropDesktop = false;
const env = { MATRIX_CLERK_USER_ID: OWNER, NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api,studio_v2_rabbits", MATRIX_USER_ID: member };
const gate = createGatewayHostFeatureGate(env);
const api = createPublicApiRoutes({
  dispatch: createAppOsDispatch({ terminal: null, terminalOwnerIds: [],
    operationHandler: createOperationHandlerLookup({ isEnabled: flag => gate.isEnabled(flag) }) }),
  gate, resolveOwner: createAppOsOwnerResolver(env),
});
const app = new Hono();
const gatewayHosts: string[] = [];
let holdProfileReply: (() => Promise<void>) | undefined;
const client = createMatrixClient({
  platformUrl: "http://platform.test", gatewayUrl: "http://records.test", localSlot: slot, auth: { kind: "session" },
  fetch: async (input, init) => {
    const req = new Request(input, init);
    gatewayHosts.push(new URL(req.url).host);
    if (dropDesktop && new URL(req.url).pathname.endsWith("desktop.watch")) throw new TypeError("Computer offline");
    const response = await app.fetch(req);
    if (new URL(req.url).pathname.endsWith("/rabbits.employees.profile")) await holdProfileReply?.();
    return response;
  },
});
let rabbits: Awaited<ReturnType<typeof createRabbitHarness>>;
let dom: JSDOM;
const ids: Record<string, string> = {};

beforeAll(async () => {
  rabbits = await createRabbitHarness({ env });
  rabbits.rabbits.registerOperations();
  rabbits.rabbits.registerEmployeeReads(createOrganizationPrecondition({ source: {
    async assertMembership({ actorId, organizationId }) {
      return (actorId === member || actorId === OWNER) && currentMemberships.has(organizationId)
        ? { member: true, expiresAt: "2099-01-01T00:00:00.000Z", aiSubmission: "members", membershipEpoch: "1" }
        : { member: false };
    },
  } }));
  for (const [index, name] of ["Alpha rabbit", "Bravo rabbit", "Private rabbit", "Unbound rabbit"].entries()) {
    ids[name] = (await rabbits.createAgent(OWNER, name, index)).id;
  }
  expect((await rabbits.request("/api/rabbits")).status).toBe(200);
  await rabbits.db.transaction().execute(async tx => {
    for (const [name, organizationId] of [["Alpha rabbit", alpha], ["Bravo rabbit", beta], ["Unbound rabbit", null], ["Private rabbit", null]] as const) {
      await sql`UPDATE rabbit_profiles SET scope=${name === "Private rabbit" ? "personal" : "org"}, organization_id=${organizationId}, role='Support',
        work_identity='{"email":"worker@example.test"}'::jsonb, home_dedicated=true, home_computer_id='work-computer'
        WHERE owner_id=${OWNER} AND rabbit_id=${ids[name]}`.execute(tx);
    }
  });
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, actor); await next(); });
  app.route("/api/v1", api.routes);
  dom = new JSDOM("<!doctype html><body></body>", { url: "http://team.test" });
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("HTMLElement", dom.window.HTMLElement);
  vi.stubGlobal("MutationObserver", dom.window.MutationObserver);
}, 120_000);

afterAll(async () => {
  cleanup(); dom?.window.close(); vi.unstubAllGlobals();
  client.dispose(); await api.closeStreams(); await rabbits?.close();
});

it("opens only bound employee records and clears the old profile on organization switch or membership loss", async () => {
  let active: string | null = alpha;
  const organization = () => active ? { organizationId: active, name: active } : null;
  const employeeSource = { client, slot, sessionKey: "fixture-member-session" };
  const host = { openTab: vi.fn(), openSettings: vi.fn() };
  const team = createTeamClient(async () => ({ status: 404, body: {} }));
  const dispose = registerTeamStudioWith(host, {
    client: team, useActiveOrganization: organization, getActiveOrganization: organization,
    useInviteLinksEnabled: () => false, useSidebarFlagLookup: () => () => true,
    useEmployeeRecordComputer: organizationId => organizationId ? { ...employeeSource, organizationId } : null,
  });
  try {
    const Tab = tabSurfaces.get("builtin:__team__")!.component;
    const tab = () => <Tab tabId="team" tabRef={teamTabRef(alpha)} active />;
    const view = render(tab());
    const ui = within(view.container);
    const first = await ui.findByRole("button", { name: "Alpha rabbit" });
    expect(ui.queryByText("Private rabbit")).toBeNull();
    expect(ui.queryByText("Bravo rabbit")).toBeNull();
    expect(ui.queryByText("Unbound rabbit")).toBeNull();
    fireEvent.click(first);
    expect(await ui.findByText("worker@example.test")).toBeTruthy();
    expect(ui.getByText("Employee")).toBeTruthy();
    expect(ui.queryByText("Private rabbit")).toBeNull();
    expect(ui.queryByText("Bravo rabbit")).toBeNull();
    active = beta;
    view.rerender(tab());
    expect(ui.queryByText("Alpha rabbit")).toBeNull();
    expect(ui.queryByText("worker@example.test")).toBeNull();
    fireEvent.click(await ui.findByRole("button", { name: "Bravo rabbit" }));
    expect(await ui.findByText("worker@example.test")).toBeTruthy();
    currentMemberships.delete(beta);
    fireEvent(window, new dom.window.Event("focus"));
    await waitFor(() => expect(ui.queryByText("worker@example.test")).toBeNull());
    expect(await within(ui.getByRole("region", { name: "Employees" })).findByRole("button", { name: "Retry" })).toBeTruthy();
    const reads = client.computer(slot).rabbits.employees;
    for (const name of ["Private rabbit", "Unbound rabbit", "Bravo rabbit"]) {
      await expect(reads.profile({ organizationId: alpha, rabbitId: ids[name]! })).rejects.toMatchObject({ code: "not_found" });
    }
    await expect(reads.list({ organizationId: beta })).rejects.toMatchObject({ code: "not_found" });
    active = null;
    view.rerender(tab());
    expect(ui.queryByText("Employee")).toBeNull();
    expect(new Set(gatewayHosts)).toEqual(new Set(["records.test"]));
  } finally { cleanup(); dispose(); }
}, 30_000);

it("keeps the employee panel closed without the flag or an organization-bound record route", () => {
  const activeOrg = { organizationId: alpha, name: "Alpha" };
  let enabled = false;
  let sourceOrg = alpha;
  const resolveSource = vi.fn(() => ({ client, slot, sessionKey: "test-session", organizationId: sourceOrg }));
  const requestsBefore = gatewayHosts.length;
  const dispose = registerTeamStudioWith({ openTab: vi.fn(), openSettings: vi.fn() }, {
    client: createTeamClient(async () => ({ status: 404, body: {} })),
    getActiveOrganization: () => activeOrg, useActiveOrganization: () => activeOrg, useInviteLinksEnabled: () => false,
    useSidebarFlagLookup: () => () => enabled, useEmployeeRecordComputer: resolveSource,
  });
  try {
    const Tab = tabSurfaces.get("builtin:__team__")!.component;
    const element = () => <Tab tabId="team" tabRef={teamTabRef(alpha)} active />;
    const view = render(element());
    expect(resolveSource).toHaveBeenLastCalledWith(null);
    expect(within(view.container).queryByRole("region", { name: "Employees" })).toBeNull();
    sourceOrg = beta;
    enabled = true;
    view.rerender(element());
    expect(resolveSource).toHaveBeenLastCalledWith(alpha);
    expect(within(view.container).queryByRole("region", { name: "Employees" })).toBeNull();
    expect(gatewayHosts.length).toBe(requestsBefore);
  } finally { cleanup(); dispose(); }
});

it("discards a successful profile reply that arrives after switching organizations", async () => {
  currentMemberships.add(beta);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const delivered = Promise.withResolvers<void>();
  let selected = alpha;
  const organization = () => ({ organizationId: selected, name: selected });
  const dispose = registerTeamStudioWith({ openTab: vi.fn(), openSettings: vi.fn() }, {
    client: createTeamClient(async () => ({ status: 404, body: {} })),
    getActiveOrganization: organization, useActiveOrganization: organization, useInviteLinksEnabled: () => false,
    useSidebarFlagLookup: () => () => true,
    useEmployeeRecordComputer: organizationId => organizationId ? { organizationId, client, slot, sessionKey: member } : null,
  });
  try {
    const Tab = tabSurfaces.get("builtin:__team__")!.component;
    const element = () => <Tab tabId="team" tabRef={teamTabRef(alpha)} active />;
    const view = render(element());
    const ui = within(view.container);
    holdProfileReply = async () => { started.resolve(); await release.promise; delivered.resolve(); };
    fireEvent.click(await ui.findByRole("button", { name: "Alpha rabbit" }));
    await started.promise;
    selected = beta;
    view.rerender(element());
    await ui.findByRole("button", { name: "Bravo rabbit" });
    await act(async () => { release.resolve(); await delivered.promise; });
    expect(ui.queryByText("Alpha rabbit")).toBeNull();
    expect(ui.queryByText("worker@example.test")).toBeNull();
    expect(ui.getByRole("button", { name: "Bravo rabbit" })).toBeTruthy();
  } finally { release.resolve(); holdProfileReply = undefined; cleanup(); dispose(); }
}, 30_000);

it("assigns an employee, approves the cost, enters view-only and retains the desktop through a dropped control poll", async () => {
  actor = OWNER;
  const { TeamEmployeePanel } = await import("../../../packages/ui/src/team/TeamEmployeePanel.js");
  // jsdom has no native dialog focus implementation. The actual controls and gateway calls run below.
  const dialogs = dom.window.HTMLDialogElement.prototype;
  dialogs.showModal = function () { this.setAttribute("open", ""); };
  dialogs.close = function () { this.removeAttribute("open"); };
  await sql`UPDATE rabbit_profiles SET home_computer_id=NULL, home_dedicated=false WHERE rabbit_id=${ids["Private rabbit"]}`.execute(rabbits.db);
  try {
    const view = render(<TeamEmployeePanel source={{ client, slot, sessionKey: "owner-session", organizationId: alpha }} />);
    const ui = within(view.container);
    fireEvent.click(await ui.findByRole("button", { name: "Assign an employee" }));
    fireEvent.click(await ui.findByRole("button", { name: /Private rabbit · Support/ }));
    fireEvent.click(ui.getByRole("button", { name: "Confirm assignment" }));
    fireEvent.click(await ui.findByRole("button", { name: "Give this employee a computer" }));
    expect(await ui.findAllByText("$12.00")).toHaveLength(2);
    expect(ui.getByText("Monthly estimate if paid")).toBeTruthy();
    expect(ui.getByText("Monthly limit if paid")).toBeTruthy();
    expect(ui.getByText("Development VM. No charge.")).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Approve and create" }));
    fireEvent.click(await ui.findByRole("button", { name: "Teleport" }));
    expect(await ui.findByText("View only")).toBeTruthy();
    const icon = await ui.findByRole("group", { name: /^Chat, position/ });
    expect(icon.draggable).toBe(false);
    fireEvent.click(await ui.findByRole("button", { name: "Take control" }));
    await ui.findByText("In control");
    expect(icon.draggable).toBe(true);
    fireEvent.keyDown(icon, { key: "ArrowRight" });
    await waitFor(() => expect(icon.getAttribute("aria-label")).toMatch(/position 36, 20/));
    expect(ui.getByText("Chat moved to 36, 20.").getAttribute("role")).toBe("status");
    dropDesktop = true;
    await ui.findByText(/Showing the last desktop update/, {}, { timeout: 12_000 });
    expect(ui.getByRole("button", { name: /^Chat, position/ }).draggable).toBe(false);
    fireEvent.click(ui.getByRole("button", { name: "Leave" }));
    expect(await ui.findByRole("button", { name: "Teleport" })).toBeTruthy();
    const result = await client.computer(slot).rabbits.employees.profile({ organizationId: alpha, rabbitId: ids["Private rabbit"]! });
    expect(result.profile.pausedUntil).toBeNull();
  } finally { dropDesktop = false; actor = member; cleanup(); }
}, 30_000);
