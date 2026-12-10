// @vitest-environment jsdom
// ENG-767 / WS-11 (963bf16f74): Web Team › Shared with me reads the organization's shared directory through the
// auth-scoped collaboration direct API, tied to the Clerk session, and opens a row as the Studio shared tab.
// Faults detected: a directory while signed out, with no organization, or for an organization other than the session's
// verified one; a directory object surviving a user or organization change (another identity's session reused);
// openShared opening anything but the contract's shared ref, or throwing on an invalid locator.
import "@testing-library/jest-dom/vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ value: { isSignedIn: true, userId: "user_a", sessionId: "sess_a", orgId: "org_alpha1" } as Record<string, unknown> }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => auth.value }));
const created = vi.hoisted(() => [] as Array<{ getOrganizationShared: () => Promise<unknown> }>);
const released = vi.hoisted(() => [] as unknown[]);
vi.mock("../../shell/src/lib/collaboration", async (load) => ({
  ...(await load<object>()),
  createShellCollaborationApi: () => { const api = { getOrganizationShared: vi.fn(async () => ({ items: [] })) }; created.push(api); return api; },
  releaseShellCollaborationApi: (api: unknown) => { released.push(api); },
}));

import { studioHost } from "@matrix-os/ui/studio";
import { openTeamShared, useWebTeamSharedDirectory } from "../../shell/src/components/organization/team-shared-directory";

afterEach(() => { cleanup(); created.length = 0; released.length = 0; auth.value = { isSignedIn: true, userId: "user_a", sessionId: "sess_a", orgId: "org_alpha1" }; });

describe("Web Team shared directory", () => {
  it("is null with no organization, while signed out, or for an organization the session has not selected", () => {
    expect(renderHook(() => useWebTeamSharedDirectory(null)).result.current).toBeNull();
    expect(renderHook(() => useWebTeamSharedDirectory("org_other1")).result.current).toBeNull();
    auth.value = { isSignedIn: false, userId: null, sessionId: null, orgId: null };
    expect(renderHook(() => useWebTeamSharedDirectory("org_alpha1")).result.current).toBeNull();
    expect(created).toHaveLength(0);
  });

  it("reads the selected organization's directory, and resets on a user or organization change", () => {
    const view = renderHook(({ org }) => useWebTeamSharedDirectory(org), { initialProps: { org: "org_alpha1" as string | null } });
    const first = view.result.current;
    expect(first).not.toBeNull();
    void first!.getOrganizationShared("org_alpha1");
    expect(created[0]!.getOrganizationShared).toHaveBeenCalledWith("org_alpha1");
    auth.value = { ...auth.value, orgId: "org_beta22" };
    view.rerender({ org: "org_beta22" });
    expect(view.result.current).not.toBe(first);
    expect(released).toContain(created[0]);
    const second = view.result.current;
    auth.value = { ...auth.value, userId: "user_b", sessionId: "sess_b" };
    view.rerender({ org: "org_beta22" });
    expect(view.result.current).not.toBe(second);
    auth.value = { isSignedIn: false, userId: null, sessionId: null, orgId: null };
    view.rerender({ org: "org_beta22" });
    expect(view.result.current).toBeNull();
  });

  it("openShared opens the contract's shared ref, and refuses an invalid locator without throwing", () => {
    const openTab = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
    try {
      openTeamShared({ scopeId: "6f1c2a4e-0b7d-4c1e-9a52-3e8f7d6c5b4a", runtimeId: "owned-ab12", ownerId: "user_owner", kind: "folder", authorityGeneration: 2 });
      openTeamShared({ scopeId: "nope", runtimeId: "owned-ab12", ownerId: "user_owner", kind: "folder", authorityGeneration: 2 });
    } finally { unbind(); warn.mockRestore(); }
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(openTab.mock.calls[0]![0]).toEqual({ kind: "shared", resourceKind: "folder", scopeId: "6f1c2a4e-0b7d-4c1e-9a52-3e8f7d6c5b4a", runtimeId: "owned-ab12", ownerId: "user_owner", authorityGeneration: 2 });
  });
});
