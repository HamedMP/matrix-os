// @vitest-environment jsdom
// ENG-767 / WS-11 (963bf16f74): Electron Team › Shared with me reads the organization's shared directory through the
// auth-scoped collaboration direct API, tied to the trusted core's signed-in user and verified organization, and opens
// a row as the Studio shared tab.
// Faults detected: a directory while signed out, with no organization, before membership is verified, or for an
// organization other than the selected one; a directory object surviving a user or organization change.
import "@testing-library/jest-dom/vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
const created = vi.hoisted(() => [] as Array<{ getOrganizationShared: () => Promise<unknown> }>);
const released = vi.hoisted(() => [] as unknown[]);
vi.mock("@desktop/renderer/src/lib/collaboration", async (load) => ({
  ...(await load<object>()),
  createDesktopCollaborationApi: () => { const api = { getOrganizationShared: vi.fn(async () => ({ items: [] })) }; created.push(api); return api; },
  releaseDesktopCollaborationApi: (api: unknown) => { released.push(api); },
}));

import { studioHost } from "@matrix-os/ui/studio";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { openTeamShared, useDesktopTeamSharedDirectory } from "@desktop/renderer/src/features/organization/team-shared-directory";

const initial = useConnection.getState();
const signedIn = { status: "signed-in" as const, userId: "user_a", platformHost: "https://app.matrix-os.com", organizationStatus: "member" as const, organizationId: "org_alpha1" };
beforeEach(() => { useConnection.setState(signedIn); });
afterEach(() => { cleanup(); created.length = 0; released.length = 0; useConnection.setState(initial, true); });

describe("Electron Team shared directory", () => {
  it("is null with no organization, while signed out, while membership loads, or for another organization", () => {
    expect(renderHook(() => useDesktopTeamSharedDirectory(null)).result.current).toBeNull();
    expect(renderHook(() => useDesktopTeamSharedDirectory("org_other1")).result.current).toBeNull();
    useConnection.setState({ organizationStatus: "loading" });
    expect(renderHook(() => useDesktopTeamSharedDirectory("org_alpha1")).result.current).toBeNull();
    useConnection.setState({ ...signedIn, status: "signed-out", userId: null });
    expect(renderHook(() => useDesktopTeamSharedDirectory("org_alpha1")).result.current).toBeNull();
    expect(created).toHaveLength(0);
  });

  it("reads the selected organization's directory, and resets on a user or organization change", () => {
    const view = renderHook(({ org }) => useDesktopTeamSharedDirectory(org), { initialProps: { org: "org_alpha1" as string | null } });
    const first = view.result.current;
    expect(first).not.toBeNull();
    void first!.getOrganizationShared("org_alpha1");
    expect(created[0]!.getOrganizationShared).toHaveBeenCalledWith("org_alpha1");
    act(() => { useConnection.setState({ organizationId: "org_beta22" }); });
    view.rerender({ org: "org_beta22" });
    expect(view.result.current).not.toBe(first);
    expect(released).toContain(created[0]);
    const second = view.result.current;
    act(() => { useConnection.setState({ userId: "user_b" }); });
    expect(view.result.current).not.toBe(second);
    act(() => { useConnection.setState({ status: "signed-out", userId: null }); });
    expect(view.result.current).toBeNull();
  });

  it("openShared opens the contract's shared ref", () => {
    const openTab = vi.fn();
    const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
    try {
      openTeamShared({ scopeId: "6f1c2a4e-0b7d-4c1e-9a52-3e8f7d6c5b4a", runtimeId: "owned-ab12", ownerId: "user_owner", kind: "chat", authorityGeneration: 3 });
    } finally { unbind(); }
    expect(openTab.mock.calls[0]![0]).toMatchObject({ kind: "shared", resourceKind: "chat", authorityGeneration: 3 });
  });
});
