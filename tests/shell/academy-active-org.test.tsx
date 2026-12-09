// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const flags = new Set<string>(["studio_v2_academy_teams"]);
vi.mock("@/components/studio/use-shell-studio-flags", () => ({
  useShellFlagLookup: () => (flag: string) => flags.has(flag),
}));
const overview = vi.fn(async ({ orgId }: { orgId: string }) => ({
  status: "enabled", orgName: orgId === "org_a" ? "Acme" : "Beta", memberCount: 7, period: "month",
  tiles: { adoption: null, weeklyActive: null, tracksInProgress: null, certificates: null }, roles: [], rows: [],
}));
const client = {
  academy: {
    org: { overview, assignments: { list: vi.fn(async () => ({ assignments: [] })), create: vi.fn() }, plans: { get: vi.fn(async () => ({ plan: null })) } },
    home: vi.fn(async () => { throw new Error("offline"); }),
  },
};
vi.mock("@/lib/matrix-client", () => ({ getShellMatrixClient: () => client }));

const { OrganizationStateProvider } = await import("@/lib/collaboration-organization-state");
const { WebAcademySurface } = await import("@/components/academy/academy-studio");

afterEach(cleanup);

// Fault detected: Web Academy ignores the shell's active organization (fixture data, the wrong org after a
// switch, or Team still shown in personal context).
describe("Web Academy follows the active organization", () => {
  it("binds Team to the member organization and hides it in personal context", async () => {
    const { rerender } = render(<OrganizationStateProvider value={{ status: "member", organizationId: "org_a" }}><WebAcademySurface /></OrganizationStateProvider>);
    fireEvent.click(await screen.findByRole("tab", { name: "Team" }));
    expect(await screen.findByText("Acme · 7 people")).toBeTruthy();
    rerender(<OrganizationStateProvider value={{ status: "member", organizationId: "org_b" }}><WebAcademySurface /></OrganizationStateProvider>);
    expect(await screen.findByText("Beta · 7 people")).toBeTruthy();
    expect(overview).toHaveBeenLastCalledWith({ orgId: "org_b", period: "month" }, expect.anything());
    rerender(<OrganizationStateProvider value={{ status: "none", organizationId: null }}><WebAcademySurface /></OrganizationStateProvider>);
    expect(screen.queryByRole("tab", { name: "Team" })).toBeNull();
    rerender(<OrganizationStateProvider value={{ status: "loading", organizationId: "org_a" }}><WebAcademySurface /></OrganizationStateProvider>);
    expect(screen.queryByRole("tab", { name: "Team" })).toBeNull();
  });
});
