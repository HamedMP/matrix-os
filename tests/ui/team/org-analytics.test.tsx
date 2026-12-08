// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { OrgUsage } from "../../../packages/contracts/src/index.js";
import { deriveOrgAnalytics, formatUsd, shiftMonth } from "../../../packages/ui/src/team/org-analytics-model.js";
import { OrgAnalyticsTab } from "../../../packages/ui/src/team/OrgAnalyticsTab.js";
import { deriveTeamSidebar } from "../../../packages/ui/src/team/team-sidebar-model.js";
import { createTeamClient, type TeamTransport } from "../../../packages/ui/src/team/team-client.js";

afterEach(cleanup);

const org = "org_2acme0000000000000000001";
const empty: OrgUsage = {
  organizationId: org, month: "2026-12", totalCents: 0, requests: 0, activePeople: 0, memberCount: 3, people: [],
  includesPersonalUse: true, observedAt: "2026-12-15T09:00:00.000Z",
};
const busy: OrgUsage = {
  ...empty, totalCents: 23_050, requests: 3, activePeople: 2,
  people: [
    { actorId: "user_theo00000000000000000", name: "Theo", spendCents: 20_000, requests: 2 },
    { actorId: "user_ava000000000000000000", spendCents: 3_050, requests: 1 },
  ],
};

describe("org analytics model (33.1, R-10)", () => {
  it("shows 'Not enough activity yet' and no zero-valued tiles when nobody used AI", () => {
    expect(deriveOrgAnalytics(empty)).toEqual({ kind: "empty", message: "Not enough activity yet" });
  });

  it("states facts: spend, people using AI out of members, requests, and that personal use is included", () => {
    const view = deriveOrgAnalytics(busy);
    if (view.kind !== "ready") throw new Error("expected data");
    expect(view.cards.map((card) => [card.label, card.value, card.detail])).toEqual([
      ["Matrix AI spend", "$230.50", "December 2026"], ["People using AI", "2", "of 3 members"], ["Requests", "3", "settled this month"],
    ]);
    expect(view.rows.map((row) => [row.name, row.spend])).toEqual([["Theo", "$200.00"], ["Unknown member", "$30.50"]]);
    expect(view.note).toMatch(/including personal use/);
    expect([formatUsd(5), shiftMonth("2026-01", -1), shiftMonth("2026-12", 1)]).toEqual(["$0.05", "2025-12", "2027-01"]);
  });

  it("puts Analytics in the Team sidebar only for admins with analytics available", () => {
    const input = { members: [], memberCount: 3, groups: [], query: "", boardOpenCount: null };
    const ids = (viewerIsAdmin: boolean, analyticsAvailable: boolean) =>
      deriveTeamSidebar({ ...input, viewerIsAdmin, analyticsAvailable }).nav.map((item) => item.id);
    expect(ids(true, true)).toContain("analytics");
    expect(ids(false, true)).not.toContain("analytics");
    expect(ids(true, false)).not.toContain("analytics");
  });
});

describe("org analytics tab", () => {
  it("loads the current month, then steps back a month with the month in the request", async () => {
    const paths: string[] = [];
    const transport: TeamTransport = async (_method, path) => {
      paths.push(path);
      return { status: 200, body: path.includes("month=2026-11") ? { ...empty, month: "2026-11" } : busy };
    };
    render(<OrgAnalyticsTab client={createTeamClient(transport)} organizationId={org} organizationName="Acme Studio" />);
    expect(await screen.findByText("$230.50")).toBeTruthy();
    expect(paths[0]).toBe(`/api/organizations/${org}/usage`);
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(await screen.findByText("Not enough activity yet")).toBeTruthy();
    expect(paths.at(-1)).toBe(`/api/organizations/${org}/usage?month=2026-11`);
  });

  it("tells a non-admin plainly instead of showing numbers", async () => {
    const transport: TeamTransport = async () => ({ status: 403, body: { error: "Forbidden" } });
    render(<OrgAnalyticsTab client={createTeamClient(transport)} organizationId={org} organizationName="Acme Studio" />);
    expect((await screen.findByRole("alert")).textContent).toBe("Only admins can see analytics.");
  });
});
