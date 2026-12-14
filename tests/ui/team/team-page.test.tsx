// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TeamRosterPageSchema, type TeamRosterPage } from "../../../packages/contracts/src/team-org.js";
import { createTeamClient, TeamClientError, type TeamTransport } from "../../../packages/ui/src/team/team-client.js";
import { applyRosterPage, deriveTeamPageView, initialTeamRosterState, TEAM_CLIENT_ROSTER_CAP } from "../../../packages/ui/src/team/team-roster-model.js";
import { TeamView } from "../../../packages/ui/src/team/TeamView.js";

afterEach(cleanup);

const org = "org_2team00000000000000000001";
const NOW = Date.parse("2026-12-08T01:00:00.000Z");

function rosterPage(names: string[], overrides: Partial<TeamRosterPage> = {}): TeamRosterPage {
  return TeamRosterPageSchema.parse({
    organization: { organizationId: org, name: "Northwind", memberCount: names.length, membershipEpoch: names.length },
    viewerRole: "org:admin",
    members: names.map((name, index) => ({
      actorId: `user_${name.toLowerCase()}${index}`,
      displayName: name,
      role: index === 0 ? "org:admin" : "org:member",
    })),
    observedAt: new Date(NOW - 10_000).toISOString(),
    ...overrides,
  });
}

function transportReturning(pages: Array<TeamRosterPage | number>): { transport: TeamTransport; calls: string[] } {
  const calls: string[] = [];
  let index = 0;
  const transport: TeamTransport = async (_method, path) => {
    calls.push(path);
    const next = pages[Math.min(index++, pages.length - 1)]!;
    return typeof next === "number" ? { status: next, body: { error: "x" } } : { status: 200, body: next };
  };
  return { transport, calls };
}

function membershipEvents() {
  const listeners = new Set<(event: { organizationId: string; membershipEpoch: number }) => void>();
  return {
    source: { subscribe: (listener: (event: { organizationId: string; membershipEpoch: number }) => void) => { listeners.add(listener); return () => listeners.delete(listener); } },
    emit: (membershipEpoch: number) => listeners.forEach((listener) => listener({ organizationId: org, membershipEpoch })),
  };
}

it("windows loaded people and keeps later pages reachable by scrolling", async () => {
  const names = Array.from({ length: 100 }, (_, index) => `Person${index}`);
  const first = rosterPage(names, { nextCursor: "another-page" });
  first.organization.memberCount = names.length + 1;
  const second = rosterPage(["Last"], { organization: first.organization });
  const { transport } = transportReturning([first, second]);
  render(<TeamView client={createTeamClient(transport)} organizationId={org} />);
  await screen.findByText("Person0");
  expect(screen.getAllByTestId("team-member").length).toBeLessThan(40);
  fireEvent.click(screen.getByText("Show more people"));
  const list = screen.getByRole("list", { name: "People" });
  expect(list.tabIndex).toBe(0);
  await waitFor(() => expect(screen.queryByText("Show more people")).toBeNull());
  const lastOffset = Number.parseFloat((list.firstElementChild as HTMLElement).style.height) - 600;
  fireEvent.scroll(list, { target: { scrollTop: lastOffset } });
  const last = await within(list).findByText("Last");
  expect(last.closest('[role="listitem"]')?.getAttribute("aria-posinset")).toBe("101");
  expect(within(list).queryByText("Person0")).toBeNull();
  expect(screen.getAllByTestId("team-member").length).toBeLessThan(40);
});

describe("Team page (spec 2789 A1, frames 15.1 and L6.2)", () => {
  it("shows the L6.2 invite empty state for a one-person org, never a roster or '0 AI employees'", async () => {
    const { transport } = transportReturning([rosterPage(["Rosa"])]);
    const onInvite = vi.fn();
    render(<TeamView client={createTeamClient(transport)} organizationId={org} onInvite={onInvite} />);
    expect(await screen.findByText("Invite your team")).toBeTruthy();
    expect(screen.queryByText(/0 AI employees/)).toBeNull();
    expect(screen.queryByTestId("team-member")).toBeNull();
    fireEvent.click(screen.getByText("Invite people"));
    expect(onInvite).toHaveBeenCalledOnce();
  });

  it("becomes the roster without a reload when org.membership.changed brings a second member", async () => {
    const { transport, calls } = transportReturning([rosterPage(["Rosa"]), rosterPage(["Rosa", "Leo"])]);
    const events = membershipEvents();
    render(<TeamView client={createTeamClient(transport)} organizationId={org} events={events.source} />);
    await screen.findByText("Invite your team");
    act(() => events.emit(1)); // same epoch: no refetch
    act(() => events.emit(2));
    await waitFor(() => expect(screen.getAllByTestId("team-member")).toHaveLength(2));
    expect(screen.getByText("Northwind · 2 people")).toBeTruthy();
    expect(calls).toHaveLength(2);
  });

  it("hides the AI employees column while WS-6 is absent instead of showing zero", () => {
    const view = deriveTeamPageView(applyRosterPage(initialTeamRosterState(NOW), rosterPage(["Rosa", "Leo"]), "replace"), NOW);
    expect(view.kind === "roster" && view.aiEmployees).toBeNull();
  });

  it("marks a roster observed more than 2 minutes ago as stale", async () => {
    const { transport } = transportReturning([rosterPage(["Rosa", "Leo"], { observedAt: new Date(Date.now() - 3 * 60_000).toISOString() })]);
    render(<TeamView client={createTeamClient(transport)} organizationId={org} />);
    expect(await screen.findByText(/may be out of date/)).toBeTruthy();
  });

  it("shows a fixed error with Retry, and renders nothing while the team gate is closed", async () => {
    const failing = transportReturning([500, rosterPage(["Rosa", "Leo"])]);
    render(<TeamView client={createTeamClient(failing.transport)} organizationId={org} />);
    expect(await screen.findByText("Couldn't load your team")).toBeTruthy();
    fireEvent.click(screen.getByText("Retry"));
    await waitFor(() => expect(screen.getAllByTestId("team-member")).toHaveLength(2));
    cleanup();
    const gated = transportReturning([503]);
    const { container } = render(<TeamView client={createTeamClient(gated.transport)} organizationId={org} />);
    await waitFor(() => expect(container.innerHTML).toBe(""));
  });

  it("does not flash a skeleton before 150 ms", () => {
    expect(deriveTeamPageView(initialTeamRosterState(NOW), NOW + 100)).toEqual({ kind: "loading", showSkeleton: false });
    expect(deriveTeamPageView(initialTeamRosterState(NOW), NOW + 150)).toEqual({ kind: "loading", showSkeleton: true });
  });

  it("caps the client roster cache and stops paging at the cap", () => {
    const many = Array.from({ length: 100 }, (_, index) => `P${index}`);
    let state = initialTeamRosterState(NOW);
    for (let pageIndex = 0; pageIndex < 21; pageIndex += 1) {
      const page = rosterPage(many, { nextCursor: "next" });
      state = applyRosterPage(state, { ...page, members: page.members.map((member) => ({ ...member, actorId: `${member.actorId}_${pageIndex}` })) }, "append");
    }
    expect(state.status === "ready" && state.members.length).toBe(TEAM_CLIENT_ROSTER_CAP);
    expect(state.status === "ready" && state.nextCursor).toBeUndefined();
  });

  it("refuses a server body that does not match the roster contract", async () => {
    const client = createTeamClient(async () => ({ status: 200, body: { members: "nope" } }));
    await expect(client.members.list({ organizationId: org })).rejects.toBeInstanceOf(TeamClientError);
  });
});

describe("Team page review fixes (#4124)", () => {
  it("clears a loaded roster when the viewer loses access, instead of showing old members", async () => {
    const { transport } = transportReturning([rosterPage(["Rosa", "Leo"]), 404]);
    const events = membershipEvents();
    await act(async () => {
      render(<TeamView client={createTeamClient(transport)} organizationId={org} events={events.source} />);
    });
    expect(screen.getAllByTestId("team-member")).toHaveLength(2);
    await act(async () => { events.emit(99); });
    expect(screen.queryAllByTestId("team-member")).toHaveLength(0);
    expect(screen.getByText("Couldn't load your team")).toBeTruthy();
  });

  it("keeps the roster through a temporary failure", async () => {
    const { transport } = transportReturning([rosterPage(["Rosa", "Leo"]), 503]);
    const events = membershipEvents();
    render(<TeamView client={createTeamClient(transport)} organizationId={org} events={events.source} />);
    await waitFor(() => expect(screen.getAllByTestId("team-member")).toHaveLength(2));
    act(() => events.emit(99));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getAllByTestId("team-member")).toHaveLength(2);
  });

  it("marks an open roster stale when it passes two minutes, with no new data", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { transport } = transportReturning([rosterPage(["Rosa", "Leo"], { observedAt: new Date(Date.now() - 119_000).toISOString() })]);
      render(<TeamView client={createTeamClient(transport)} organizationId={org} />);
      await waitFor(() => expect(screen.getAllByTestId("team-member")).toHaveLength(2));
      expect(screen.queryByText(/may be out of date/)).toBeNull();
      await act(async () => { vi.advanceTimersByTime(2_000); });
      // React's passive effect that schedules the stale timer runs on the faked scheduler too, so the timer can land
      // just past the 2 s window; findBy keeps polling while shouldAdvanceTime moves the fake clock on.
      expect(await screen.findByText(/may be out of date/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a response larger than the read cap", async () => {
    const huge = "x".repeat(1024 * 1024 + 10);
    const { createFetchTeamTransport } = await import("../../../packages/ui/src/team/team-client.js");
    const transport = createFetchTeamTransport({ baseUrl: "https://app.test", fetchImpl: async () => new Response(huge, { status: 200 }) });
    await expect(createTeamClient(transport).members.list({ organizationId: org })).rejects.toBeInstanceOf(TeamClientError);
  });
});
