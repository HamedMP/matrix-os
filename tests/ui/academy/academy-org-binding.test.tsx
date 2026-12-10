// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MatrixClientError, type AcademyOrgGateway } from "../../../packages/client/src/index.js";
import type { TeamOverview } from "../../../packages/contracts/src/academy/index.js";
import { AcademySurface } from "../../../packages/ui/src/academy/index.js";
import { FIXTURE_TEAM } from "../../../packages/ui/src/academy/fixture-data.js";

afterEach(cleanup);
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
});

const overviewFor = (orgName: string, memberCount: number): TeamOverview => ({ ...FIXTURE_TEAM, orgName, memberCount });

/** The generated `client.academy.org.*` namespace, answering per organization. */
function platform(overview: (orgId: string) => Promise<TeamOverview>) {
  const calls = vi.fn(async (input: { orgId: string }) => overview(input.orgId));
  const gateway = {
    academy: {
      org: {
        overview: calls,
        assignments: { list: vi.fn(async () => ({ assignments: [] })), create: vi.fn(async () => ({ id: "a", people: 0 })) },
        plans: { get: vi.fn(async () => ({ plan: null })) },
      },
    },
  } as unknown as AcademyOrgGateway;
  return { gateway, calls };
}

const openTeam = async () => fireEvent.click(await screen.findByRole("tab", { name: "Team" }));

// Fault detected: the Team screen shows fixture data, another organization's data after a switch, or
// organization data after the person lost the organization.
describe("Academy for teams binds the host's active organization", () => {
  it("hides Team with no organization or with the teams flag off", async () => {
    const { gateway } = platform(async () => overviewFor("Acme", 7));
    const { rerender } = render(<AcademySurface teams platform={gateway} orgId={null} />);
    expect(await screen.findByRole("tab", { name: "Home" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Team" })).toBeNull();
    rerender(<AcademySurface teams={false} platform={gateway} orgId="org_a" />);
    expect(screen.queryByRole("tab", { name: "Team" })).toBeNull();
  });

  it("reads the active organization through academy.org.*, not the fixture", async () => {
    const { gateway, calls } = platform(async (orgId) => overviewFor(orgId === "org_a" ? "Acme" : "Beta", 7));
    render(<AcademySurface teams platform={gateway} orgId="org_a" />);
    await openTeam();
    expect((await screen.findByText("Acme · 7 people")).closest(".ph-no-capture")).not.toBeNull();
    expect(calls).toHaveBeenCalledWith({ orgId: "org_a", period: "month" }, expect.anything());
  });

  it("switches organization without ever showing the previous one's late answer", async () => {
    let releaseA: (value: TeamOverview) => void = () => undefined;
    const { gateway } = platform((orgId) => (orgId === "org_a"
      ? new Promise<TeamOverview>((resolve) => { releaseA = resolve; })
      : Promise.resolve(overviewFor("Beta", 9))));
    const { rerender } = render(<AcademySurface teams platform={gateway} orgId="org_a" accountId="user_1" />);
    await openTeam();
    rerender(<AcademySurface teams platform={gateway} orgId="org_b" accountId="user_1" />);
    expect(await screen.findByText("Beta · 9 people")).toBeTruthy();
    await act(async () => { releaseA(overviewFor("Acme", 7)); });
    expect(screen.queryByText("Acme · 7 people")).toBeNull();
    expect(screen.getByText("Beta · 9 people")).toBeTruthy();
  });

  it("drops the Team view when the person leaves the organization", async () => {
    const { gateway } = platform(async () => overviewFor("Acme", 7));
    const { rerender } = render(<AcademySurface teams platform={gateway} orgId="org_a" />);
    await openTeam();
    expect(await screen.findByText("Acme · 7 people")).toBeTruthy();
    rerender(<AcademySurface teams platform={gateway} orgId={null} />);
    await waitFor(() => expect(screen.queryByRole("tab", { name: "Team" })).toBeNull());
    expect(screen.queryByText("Acme · 7 people")).toBeNull();
    expect(screen.getByRole("tab", { name: "Home" }).getAttribute("aria-selected")).toBe("true");
  });

  it("explains access denial without showing an upsell or organization data", async () => {
    for (const code of ["denied", "not_found"] as const) {
      const { gateway } = platform(async () => { throw new MatrixClientError(code); });
      render(<AcademySurface teams platform={gateway} orgId="org_a" />);
      await openTeam();
      expect(await screen.findByText("An organization admin can access this view.")).toBeTruthy();
      expect(screen.queryByTestId("academy-team-off")).toBeNull();
      expect(screen.queryByTestId("academy-team")).toBeNull();
      cleanup();
    }
  });
});
