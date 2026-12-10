// @vitest-environment jsdom
// Outcome (t14m 03:5x): on the local dev door (dev auth bypass, Clerk never loads) Web Team shows the platform's
// organization ('Matrix (dev)' from the dev org fixture) instead of "No organization"; with Clerk loaded nothing changes.
// Faults detected: the Team pane stuck on "No organization" on the dev door; a production page (Clerk loaded, or no
// dev-owner marker) reading the platform org list or switching org source.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const clerk = vi.hoisted(() => ({ userId: null as string | null, organization: null as { id: string; name: string } | null }));
const listing = vi.hoisted(() => ({ scopes: [] as Array<string | null>, value: { state: "loading" } as unknown }));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, userId: clerk.userId, sessionId: null, orgId: clerk.organization?.id ?? null }),
  useOrganization: () => ({ organization: clerk.organization }),
}));
vi.mock("../../shell/src/components/organization/useShellOrganizations", () => ({
  useShellOrganizationsFor: (scope: string | null) => { listing.scopes.push(scope); return listing.value; },
}));
vi.mock("../../shell/src/lib/posthog-client", () => ({ getShellFeatureFlagSource: () => undefined }));

import { useTeamActiveOrganization } from "../../shell/src/components/organization/team-studio";

const org = (organizationId: string, name: string) => ({ organizationId, name, slug: name.toLowerCase(), role: "org:admin", memberCount: 1, aiSubmission: "members", membershipEpoch: 1 });

afterEach(() => {
  clerk.userId = null;
  clerk.organization = null;
  listing.scopes = [];
  listing.value = { state: "loading" };
  delete document.documentElement.dataset.matrixDevOwnerInventory;
});

describe("Team's active organization", () => {
  it("on the dev door without Clerk, uses the first organization the platform lists", () => {
    document.documentElement.dataset.matrixDevOwnerInventory = "1";
    listing.value = { state: "loaded", complete: true, organizations: [org("org_MatrixDev", "Matrix (dev)"), org("org_Other", "Other")] };
    const { result } = renderHook(() => useTeamActiveOrganization());
    expect(result.current).toEqual({ organizationId: "org_MatrixDev", name: "Matrix (dev)" });
    expect(listing.scopes.at(-1)).toBe("local-preview-directory");
  });

  it("with Clerk loaded, the Clerk organization wins and the platform list is never read", () => {
    document.documentElement.dataset.matrixDevOwnerInventory = "1";
    clerk.userId = "user_1";
    clerk.organization = { id: "org_Clerk1", name: "Acme" };
    listing.value = { state: "loaded", complete: true, organizations: [org("org_MatrixDev", "Matrix (dev)")] };
    expect(renderHook(() => useTeamActiveOrganization()).result.current).toEqual({ organizationId: "org_Clerk1", name: "Acme" });
    expect(listing.scopes.every((scope) => scope === null)).toBe(true);
  });

  it("a signed-in Clerk user without an organization stays on No organization, even on a door host", () => {
    document.documentElement.dataset.matrixDevOwnerInventory = "1";
    clerk.userId = "user_1";
    listing.value = { state: "loaded", complete: true, organizations: [org("org_MatrixDev", "Matrix (dev)")] };
    expect(renderHook(() => useTeamActiveOrganization()).result.current).toBeNull();
    expect(listing.scopes.every((scope) => scope === null)).toBe(true);
  });

  it("a page without the dev-owner marker (production) never falls back", () => {
    listing.value = { state: "loaded", complete: true, organizations: [org("org_MatrixDev", "Matrix (dev)")] };
    expect(renderHook(() => useTeamActiveOrganization()).result.current).toBeNull();
    expect(listing.scopes.every((scope) => scope === null)).toBe(true);
  });
});

void React;
