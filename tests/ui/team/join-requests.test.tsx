// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { JoinRequest, JoinRequestPage } from "../../../packages/contracts/src/team-org.js";
import { createTeamClient, type TeamTransport } from "../../../packages/ui/src/team/team-client.js";
import {
  applyJoinRequestPage,
  deriveJoinRequestsView,
  initialJoinRequestsState,
  JOIN_REQUESTS_CLIENT_CAP,
  joinRequestKey,
  markJoinRequestConflict,
  markJoinRequestFailed,
  markJoinRequestPending,
  removeJoinRequest,
  shouldHideJoinRequests,
} from "../../../packages/ui/src/team/join-requests-model.js";
import { JoinRequestsSection } from "../../../packages/ui/src/team/JoinRequestsSection.js";
import { TeamSettingsPanel } from "../../../packages/ui/src/team/TeamSettingsPanel.js";

afterEach(cleanup);

const ORG = "org_2team00000000000000000001";
const ORG_B = "org_2other0000000000000000001";
const INVITE_A = "11111111-1111-4111-8111-111111111111";
const INVITE_B = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-12-08T12:00:00.000Z");

function requestRow(overrides: Partial<JoinRequest> = {}): JoinRequest {
  return {
    inviteId: INVITE_A,
    actorId: "user_ava000000000000000000",
    displayName: "Ava Chen",
    emailAddress: "ava@northwind.test",
    label: "Link nw-7Hq2",
    role: "org:member",
    requestedAt: new Date(NOW - 2 * 86_400_000).toISOString(),
    revision: 3,
    ...overrides,
  };
}

const ROSTER = {
  organization: { organizationId: ORG, name: "Northwind", memberCount: 2, membershipEpoch: 2 },
  viewerRole: "org:admin",
  members: [
    { actorId: "user_rosa00000000000000000", displayName: "Rosa", role: "org:admin", joinedAt: "2026-12-01T00:00:00.000Z" },
    { actorId: "user_leo000000000000000000", displayName: "Leo", role: "org:member", joinedAt: "2026-12-01T00:00:00.000Z" },
  ],
  observedAt: new Date(NOW).toISOString(),
};

type TransportResult = { status: number; body: unknown };
type Handler = (body: unknown, path: string) => TransportResult | Promise<TransportResult>;

function fakeServer(handlers: Partial<Record<string, Handler>> = {}) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const transport: TeamTransport = async (method, path, body) => {
    calls.push({ method, path, body });
    const normalized = path.replace(/\?.*$/, "").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ":id");
    const exact = handlers[`${method} ${path}`];
    if (exact) return exact(body, path);
    const handler = handlers[`${method} ${normalized}`];
    if (handler) return handler(body, path);
    if (normalized.endsWith("/team")) return { status: 200, body: ROSTER };
    if (normalized.endsWith("/groups")) return { status: 200, body: { groups: [] } };
    if (normalized.endsWith("/invites") && method === "GET") return { status: 200, body: { invites: [] } };
    return { status: 500, body: { error: "unhandled" } };
  };
  return { client: createTeamClient(transport), calls };
}

describe("join-requests view model (spec 2789 R-12..R-15, layer A3)", () => {
  it("derives row labels, accessible button labels, role badges, and name fallbacks", () => {
    const ava = requestRow();
    const emailOnly = requestRow({
      inviteId: INVITE_B,
      actorId: "user_leo000000000000000000",
      displayName: undefined,
      emailAddress: "leo@northwind.test",
      role: "org:admin",
      requestedAt: new Date(NOW - 3 * 3_600_000).toISOString(),
      label: "Link nw-9K1z",
    });
    const anonymous = requestRow({
      inviteId: INVITE_B,
      actorId: "user_anon00000000000000000",
      displayName: undefined,
      emailAddress: undefined,
      requestedAt: new Date(NOW - 10_000).toISOString(),
      label: "Link nw-9K1z",
    });
    const state = applyJoinRequestPage(initialJoinRequestsState(), { requests: [ava, emailOnly, anonymous] }, "replace");
    const view = deriveJoinRequestsView(state, NOW);
    expect(view.kind).toBe("ready");
    if (view.kind !== "ready") return;
    expect(view.heading).toBe("Waiting for approval · 3");
    expect(view.emptyMessage).toBeNull();
    expect(view.rows[0]).toMatchObject({
      name: "Ava Chen",
      email: "ava@northwind.test",
      roleLabel: "Member",
      subtitle: "Asked 2 days ago · via Link nw-7Hq2",
      approveLabel: "Approve Ava Chen",
      denyLabel: "Deny Ava Chen",
      disabled: false,
      pendingLabel: null,
      errorMessage: null,
    });
    expect(view.rows[1]).toMatchObject({
      name: "leo@northwind.test",
      email: null,
      roleLabel: "Admin",
      subtitle: "Asked 3 h ago · via Link nw-9K1z",
      approveLabel: "Approve leo@northwind.test",
      denyLabel: "Deny leo@northwind.test",
    });
    expect(view.rows[2]).toMatchObject({
      name: "Unknown applicant",
      email: null,
      subtitle: "Asked just now · via Link nw-9K1z",
    });
  });

  it("derives the empty state when no one is waiting", () => {
    const state = applyJoinRequestPage(initialJoinRequestsState(), { requests: [] }, "replace");
    const view = deriveJoinRequestsView(state, NOW);
    expect(view).toMatchObject({
      kind: "ready",
      heading: "Waiting for approval · 0",
      count: 0,
      emptyMessage: "No one is waiting to join",
      rows: [],
      hasMore: false,
    });
  });

  it("derives optimistic pending, error, conflict, and removal transitions", () => {
    const ava = requestRow();
    const key = joinRequestKey(ava);
    const loaded = applyJoinRequestPage(initialJoinRequestsState(), { requests: [ava] }, "replace");

    const approving = deriveJoinRequestsView(markJoinRequestPending(loaded, key, "approve"), NOW);
    expect(approving.kind === "ready" && approving.rows[0]).toMatchObject({ pendingLabel: "Approving…", disabled: true });

    const denying = deriveJoinRequestsView(markJoinRequestPending(loaded, key, "deny"), NOW);
    expect(denying.kind === "ready" && denying.rows[0]).toMatchObject({ pendingLabel: "Denying…", disabled: true });

    const failed = deriveJoinRequestsView(markJoinRequestFailed(loaded, key, "Couldn't save · Retry"), NOW);
    expect(failed.kind === "ready" && failed.rows[0]).toMatchObject({ errorMessage: "Couldn't save · Retry", disabled: false });

    const conflicted = deriveJoinRequestsView(markJoinRequestConflict(loaded, key), NOW);
    expect(conflicted.kind === "ready" && conflicted.notice).toBe("Changed elsewhere");
    expect(conflicted.kind === "ready" && conflicted.rows[0]?.errorMessage).toBe("Changed elsewhere");

    const removed = deriveJoinRequestsView(removeJoinRequest(loaded, key), NOW);
    expect(removed).toMatchObject({ kind: "ready", heading: "Waiting for approval · 0", emptyMessage: "No one is waiting to join", rows: [] });
  });

  it("appends pages without duplicates and caps the client list at 500 rows", () => {
    let state = initialJoinRequestsState();
    for (let pageIndex = 0; pageIndex < 6; pageIndex += 1) {
      const page: JoinRequestPage = {
        requests: Array.from({ length: 100 }, (_, i) => requestRow({ actorId: `user_p${pageIndex}_${i}` })),
        nextCursor: `cursor_${pageIndex + 1}`,
      };
      state = applyJoinRequestPage(state, page, pageIndex === 0 ? "replace" : "append");
    }
    expect(JOIN_REQUESTS_CLIENT_CAP).toBe(500);
    const view = deriveJoinRequestsView(state, NOW);
    expect(view.kind).toBe("ready");
    if (view.kind !== "ready") return;
    expect(view.rows).toHaveLength(500);
    expect(view.hasMore).toBe(false);
  });

  it("hides on forbidden (403) and unavailable (503), and does not hide on server failure (500)", () => {
    expect(shouldHideJoinRequests("forbidden")).toBe(true);
    expect(shouldHideJoinRequests("unavailable")).toBe(true);
    expect(shouldHideJoinRequests("failed")).toBe(false);
    expect(deriveJoinRequestsView(initialJoinRequestsState(), NOW)).toEqual({ kind: "hidden" });
    expect(deriveJoinRequestsView({ status: "hidden" }, NOW)).toEqual({ kind: "hidden" });
  });
});

describe("JoinRequestsSection and TeamSettingsPanel mount (spec 2789 layer A3)", () => {
  it("shows waiting applicants to an admin above the invite list in TeamSettingsPanel", async () => {
    const ava = requestRow();
    const leo = requestRow({ actorId: "user_leo000000000000000000", displayName: "Leo Park", emailAddress: undefined, role: "org:admin", revision: 5 });
    const { client } = fakeServer({
      [`GET /api/organizations/${ORG}/join-requests`]: () => ({ status: 200, body: { requests: [ava, leo] } }),
    });
    render(<TeamSettingsPanel client={client} organizationId={ORG} organizationName="Northwind" linksEnabled={true} />);
    await screen.findByText("Waiting for approval · 2");
    const queueHeading = screen.getByRole("heading", { name: "Waiting for approval · 2" });
    const invitesHeading = screen.getByRole("heading", { name: "Invites" });
    expect(queueHeading.compareDocumentPosition(invitesHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Ava Chen")).toBeTruthy();
    expect(screen.getByText("Leo Park")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve Ava Chen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deny Ava Chen" })).toBeTruthy();
  });

  it("hides the queue from a member in TeamSettingsPanel even when linksEnabled is true", async () => {
    const { client } = fakeServer({
      [`GET /api/organizations/${ORG}/invites`]: () => ({ status: 403, body: { error: "Forbidden" } }),
      [`GET /api/organizations/${ORG}/join-requests`]: () => ({ status: 403, body: { error: "Forbidden" } }),
    });
    render(<TeamSettingsPanel client={client} organizationId={ORG} organizationName="Northwind" linksEnabled={true} />);
    await screen.findByText("Rosa");
    expect(screen.queryByText(/Waiting for approval/)).toBeNull();
    expect(screen.queryByText("Invites")).toBeNull();
  });

  it("shows nothing to a member (403), never an error", async () => {
    const { client } = fakeServer({
      [`GET /api/organizations/${ORG}/join-requests`]: () => ({ status: 403, body: { error: "Forbidden" } }),
    });
    const { container } = render(<JoinRequestsSection client={client} organizationId={ORG} now={NOW} />);
    await waitFor(() => expect(container.innerHTML).toBe(""));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Waiting for approval/)).toBeNull();
  });

  it("hides the section when the team_invite_links gate answers 503, never showing an error", async () => {
    const { client } = fakeServer({
      [`GET /api/organizations/${ORG}/join-requests`]: () => ({ status: 503, body: { error: "unavailable" } }),
    });
    const { container } = render(<JoinRequestsSection client={client} organizationId={ORG} now={NOW} />);
    await waitFor(() => expect(container.innerHTML).toBe(""));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Waiting for approval/)).toBeNull();
  });

  it("shows 'Approving…' optimistically, sends the revision, and removes the row on success", async () => {
    const ava = requestRow({ revision: 7 });
    let release!: (value: TransportResult) => void;
    const { client, calls } = fakeServer({
      [`GET /api/organizations/${ORG}/join-requests`]: () => ({ status: 200, body: { requests: [ava] } }),
      [`POST /api/organizations/${ORG}/invites/:id/decide`]: () => new Promise((resolve) => { release = resolve; }),
    });
    render(<JoinRequestsSection client={client} organizationId={ORG} now={NOW} />);
    const approve = await screen.findByRole("button", { name: "Approve Ava Chen" });
    fireEvent.click(approve);
    expect(screen.getByText("Approving…")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Approve Ava Chen" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Deny Ava Chen" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release({ status: 200, body: { status: "joined", organizationId: ORG, organizationName: "Northwind" } }));
    await waitFor(() => expect(screen.queryByText("Ava Chen")).toBeNull());
    expect(screen.getByText("No one is waiting to join")).toBeTruthy();
    expect(calls.find((call) => call.method === "POST")).toEqual({
      method: "POST",
      path: `/api/organizations/${ORG}/invites/${INVITE_A}/decide`,
      body: { actorId: ava.actorId, decision: "approve", revision: 7 },
    });
  });

  it("shows 'Denying…' optimistically and removes the row when deny answers 200 invalid", async () => {
    const ava = requestRow({ revision: 4 });
    let release!: (value: TransportResult) => void;
    const { client, calls } = fakeServer({
      [`GET /api/organizations/${ORG}/join-requests`]: () => ({ status: 200, body: { requests: [ava] } }),
      [`POST /api/organizations/${ORG}/invites/:id/decide`]: () => new Promise((resolve) => { release = resolve; }),
    });
    render(<JoinRequestsSection client={client} organizationId={ORG} now={NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: "Deny Ava Chen" }));
    expect(screen.getByText("Denying…")).toBeTruthy();
    await act(async () => release({ status: 200, body: { status: "invalid" } }));
    await waitFor(() => expect(screen.queryByText("Ava Chen")).toBeNull());
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({
      actorId: ava.actorId,
      decision: "deny",
      revision: 4,
    });
  });

  it("reloads the list and shows 'Changed elsewhere' on a 409 conflict without leaking raw server text", async () => {
    const staleAva = requestRow({ revision: 2 });
    const freshLeo = requestRow({ actorId: "user_leo000000000000000000", displayName: "Leo Park", revision: 1 });
    let loads = 0;
    const { client } = fakeServer({
      [`GET /api/organizations/${ORG}/join-requests`]: () => {
        loads += 1;
        return { status: 200, body: { requests: loads === 1 ? [staleAva] : [freshLeo] } };
      },
      [`POST /api/organizations/${ORG}/invites/:id/decide`]: () => ({
        status: 409,
        body: { error: "Postgres serialization failure on row 42" },
      }),
    });
    render(<JoinRequestsSection client={client} organizationId={ORG} now={NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve Ava Chen" }));
    await waitFor(() => expect(loads).toBe(2));
    expect(await screen.findByText("Leo Park")).toBeTruthy();
    expect(screen.queryByText("Ava Chen")).toBeNull();
    expect(screen.getByText("Changed elsewhere")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Postgres");
  });

  it("keeps the row with 'Couldn't save · Retry' on other errors and never shows raw server text", async () => {
    const ava = requestRow({ revision: 3 });
    let attempts = 0;
    const { client } = fakeServer({
      [`GET /api/organizations/${ORG}/join-requests`]: () => ({ status: 200, body: { requests: [ava] } }),
      [`POST /api/organizations/${ORG}/invites/:id/decide`]: () => {
        attempts += 1;
        if (attempts === 1) return { status: 500, body: { error: "Clerk 502 at /v1/memberships" } };
        return { status: 200, body: { status: "joined", organizationId: ORG, organizationName: "Northwind" } };
      },
    });
    render(<JoinRequestsSection client={client} organizationId={ORG} now={NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve Ava Chen" }));
    expect(await screen.findByText("Couldn't save · Retry")).toBeTruthy();
    expect(screen.getByText("Ava Chen")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Clerk");
    // Buttons are re-enabled so the admin can retry.
    fireEvent.click(screen.getByRole("button", { name: "Approve Ava Chen" }));
    await waitFor(() => expect(screen.queryByText("Ava Chen")).toBeNull());
  });

  it("renders the empty state when the queue is empty", async () => {
    const { client } = fakeServer({
      [`GET /api/organizations/${ORG}/join-requests`]: () => ({ status: 200, body: { requests: [] } }),
    });
    render(<JoinRequestsSection client={client} organizationId={ORG} now={NOW} />);
    expect(await screen.findByRole("heading", { name: "Waiting for approval · 0" })).toBeTruthy();
    expect(screen.getByText("No one is waiting to join")).toBeTruthy();
  });

  it("pages with 'Show more' when nextCursor is returned", async () => {
    const ava = requestRow({ actorId: "user_ava000000000000000000", displayName: "Ava Chen" });
    const maya = requestRow({ actorId: "user_maya00000000000000000", displayName: "Maya Lin" });
    const { client, calls } = fakeServer({
      [`GET /api/organizations/${ORG}/join-requests`]: (_body, path) => (
        path.includes("cursor=page2")
          ? { status: 200, body: { requests: [maya] } }
          : { status: 200, body: { requests: [ava], nextCursor: "page2" } }
      ),
    });
    render(<JoinRequestsSection client={client} organizationId={ORG} now={NOW} />);
    // Generous waits: the second page renders after a state update that can take >1 s on a loaded CI host.
    expect(await screen.findByText("Ava Chen", undefined, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Waiting for approval · 1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(await screen.findByText("Maya Lin", undefined, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Waiting for approval · 2" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(calls[1]?.path).toBe(`/api/organizations/${ORG}/join-requests?cursor=page2`);
  });

  it("clears the previous organization's applicants immediately when switching organizations", async () => {
    const ava = requestRow({ displayName: "Ava Chen" });
    const { client } = fakeServer({
      [`GET /api/organizations/${ORG}/join-requests`]: () => ({ status: 200, body: { requests: [ava] } }),
      [`GET /api/organizations/${ORG_B}/join-requests`]: () => ({ status: 503, body: { error: "unavailable" } }),
    });
    const { rerender } = render(<JoinRequestsSection client={client} organizationId={ORG} now={NOW} />);
    expect(await screen.findByText("Ava Chen")).toBeTruthy();
    rerender(<JoinRequestsSection client={client} organizationId={ORG_B} now={NOW} />);
    expect(screen.queryByText("Ava Chen")).toBeNull();
    await waitFor(() => expect(screen.queryByText(/Waiting for approval/)).toBeNull());
  });
});
